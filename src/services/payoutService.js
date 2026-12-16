const Payout = require("../models/Payout");
const Earnings = require("../models/Earnings");
const Provider = require("../models/Provider");
const AppError = require("../utils/AppError");
const {
  EARNINGS_STATUSES,
  PAYOUT_METHODS,
  PAYOUT_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../constants/enums");

const MIN_PAYOUT_AMOUNT = 500;

function normalizePayoutMethod(input) {
  if (!input || input === "Configured payout method") return PAYOUT_METHODS.BANK_TRANSFER;
  const allowed = Object.values(PAYOUT_METHODS);
  if (allowed.includes(input)) return input;
  throw new AppError("Unsupported payout method.", 400, "INVALID_PAYOUT_METHOD");
}

function getEarningStatus(doc) {
  return doc?.earnings_status ?? doc?.status;
}

function getEarningAmount(doc) {
  return Number(doc?.net_earnings ?? doc?.earnings_amount ?? doc?.amount ?? 0) || 0;
}

function resolveProviderDestination(provider) {
  if (!provider || typeof provider !== "object") {
    return null;
  }
  const bankDetails = provider.bank_details || provider.bankDetails || provider.payout_details || {};
  const accNumber =
    bankDetails.account_number ||
    bankDetails.accountNumber ||
    provider.bank_account_number ||
    provider.account_number ||
    "";
  const bankName =
    bankDetails.bank_name ||
    bankDetails.bankName ||
    provider.bank_name ||
    "Bank Account";

  if (accNumber) {
    const clean = String(accNumber).replace(/\s+/g, "");
    const last4 = clean.slice(-4);
    return `${bankName} •••• ${last4}`;
  }

  return (
    bankDetails.reference ||
    bankDetails.label ||
    provider.payout_destination ||
    provider.destination_ref ||
    null
  );
}

function activeReservedCents(earning) {
  const list = Array.isArray(earning?.allocations) ? earning.allocations : [];
  return list
    .filter((a) => a && (a.status === "RESERVED" || a.status === "PAID"))
    .reduce((sum, a) => sum + Math.round((Number(a.amount) || 0) * 100), 0);
}

function availableEarningCents(earning) {
  const totalCents = Math.round(getEarningAmount(earning) * 100);
  return Math.max(0, totalCents - activeReservedCents(earning));
}

function availableEarningsFilter(providerId) {
  return {
    provider_id: providerId,
    earnings_status: EARNINGS_STATUSES.AVAILABLE,
    currency: "LKR",
    earnings_amount: { $gte: 0.01 }
  };
}

function getDateRangeStart(dateRange) {
  if (!dateRange || dateRange === "all") return null;
  const daysMap = {
    "30d": 30,
    "90d": 90,
    "180d": 180
  };
  const days = daysMap[dateRange];
  if (!days) return null;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

async function getProviderEarningsSummary(providerId) {
  const result = {
    availableForPayout: 0,
    processingPayouts: 0,
    successfullyPaid: 0,
    totalRecordedEarnings: 0,
    awaitingEligibility: 0,
    availableDocs: []
  };

  if (!providerId) return result;

  const docs = await Earnings.find({ provider_id: providerId }).lean();
  let availableCentsSum = 0;

  for (const doc of docs) {
    const amount = getEarningAmount(doc);
    const status = getEarningStatus(doc);
    result.totalRecordedEarnings += amount;

    if (doc.earnings_status === EARNINGS_STATUSES.AVAILABLE && doc.currency === "LKR") {
      const remCents = availableEarningCents(doc);
      if (remCents > 0) {
        result.availableDocs.push({ ...doc, remaining_amount: remCents / 100 });
        availableCentsSum += remCents;
      }
    } else if (status === EARNINGS_STATUSES.PAID_OUT) {
      result.successfullyPaid += amount;
    } else if (
      [
        EARNINGS_STATUSES.PENDING,
        EARNINGS_STATUSES.CALCULATED,
        EARNINGS_STATUSES.CONFIRMED,
        EARNINGS_STATUSES.ON_HOLD
      ].includes(status)
    ) {
      result.awaitingEligibility += amount;
    }
  }

  result.availableForPayout = availableCentsSum / 100;
  return result;
}

async function getEligibility(providerId, earnings) {
  const reasons = [];
  let provider = null;

  if (providerId) {
    provider = await Provider.findById(providerId).lean();
  }

  const summary = earnings || (await getProviderEarningsSummary(providerId));
  const destinationRef = resolveProviderDestination(provider);

  if (provider?.account_status !== PROVIDER_ACCOUNT_STATUSES.ACTIVE) {
    reasons.push("An active provider account is required for payout.");
  }

  if (!destinationRef) reasons.push("Configure a payout destination before requesting a payout.");

  if (summary.availableForPayout < MIN_PAYOUT_AMOUNT) {
    reasons.push(
      `Minimum payout amount is LKR ${MIN_PAYOUT_AMOUNT.toLocaleString()}.`
    );
  }

  return {
    eligible: reasons.length === 0,
    minPayoutAmount: MIN_PAYOUT_AMOUNT,
    availableForPayout: summary.availableForPayout,
    partialPayoutsAllowed: true,
    destinationConfigured: Boolean(destinationRef),
    destinationRef: maskDestination(destinationRef),
    reasons
  };
}

function maskDestination(value) {
  const reference = String(value ?? "").trim();
  return reference ? `•••• ${reference.length > 4 ? reference.slice(-4) : ""}`.trim() : null;
}

function presentPayout(record) {
  return { ...record, destination_ref: maskDestination(record.destination_ref) };
}

async function getDashboard(providerId, months = 6) {
  const earnings = await getProviderEarningsSummary(providerId);
  const eligibility = await getEligibility(providerId, earnings);

  const payouts = providerId
    ? await Payout.find({ provider_id: providerId }).sort({ created_at: -1 }).lean()
    : [];

  const processingStatuses = [
    PAYOUT_STATUSES.PENDING,
    PAYOUT_STATUSES.AWAITING_APPROVAL,
    PAYOUT_STATUSES.APPROVED,
    PAYOUT_STATUSES.PROCESSING
  ];

  const processingFromDb = payouts
    .filter((p) => processingStatuses.includes(p.payout_status))
    .reduce((sum, p) => sum + (Number(p.payout_amount) || 0), 0);

  const paidFromDb = payouts
    .filter((p) => p.payout_status === PAYOUT_STATUSES.SUCCESSFUL)
    .reduce((sum, p) => sum + (Number(p.payout_amount) || 0), 0);

  const count = Math.max(1, Math.min(24, Number(months) || 6));
  const now = new Date();
  const activity = [];

  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 1);

    const monthPayouts = payouts.filter((p) => {
      const dt = new Date(p.created_at);
      return dt >= start && dt < end;
    });

    const successful = monthPayouts
      .filter((p) => p.payout_status === PAYOUT_STATUSES.SUCCESSFUL)
      .reduce((s, p) => s + (Number(p.payout_amount) || 0), 0);

    const processing = monthPayouts
      .filter((p) => processingStatuses.includes(p.payout_status))
      .reduce((s, p) => s + (Number(p.payout_amount) || 0), 0);

    activity.push({
      month: d.getMonth() + 1,
      year: d.getFullYear(),
      monthLabel: d.toLocaleString("en-US", { month: "short" }),
      yearLabel: i === 0 ? String(d.getFullYear()) : "",
      successful,
      processing
    });
  }

  return {
    providerId,
    summary: {
      availableForPayout: earnings.availableForPayout,
      processingPayouts: processingFromDb,
      successfullyPaid: paidFromDb,
      totalRecordedEarnings: earnings.totalRecordedEarnings,
      awaitingEligibility: earnings.awaitingEligibility,
      currency: "LKR"
    },
    destination: {
      reference: eligibility.destinationRef,
      label: eligibility.destinationRef ? "Configured payout destination" : "No destination configured"
    },
    eligibility,
    activity,
    recentPayouts: payouts.slice(0, 5).map(presentPayout)
  };
}

async function requestPayout(providerId, payload = {}) {
  if (!providerId) throw new AppError("Provider profile is required.", 403, "PAYOUT_PROVIDER_REQUIRED");
  const rawAmount = payload?.payout_amount ?? payload?.amount;
  const amount = Number(rawAmount);
  const requestedCents = Math.round(amount * 100);
  const currency = String(payload?.currency || "LKR").trim().toUpperCase();
  if (
    !Number.isSafeInteger(requestedCents) ||
    requestedCents < MIN_PAYOUT_AMOUNT * 100 ||
    amount !== requestedCents / 100 ||
    currency !== "LKR"
  ) {
    throw new AppError(
      `Enter an LKR payout amount of at least ${MIN_PAYOUT_AMOUNT} with up to two decimal places.`,
      400,
      "INVALID_PAYOUT_AMOUNT"
    );
  }
  const method = normalizePayoutMethod(payload?.payout_method);

  return Payout.db.transaction(async (session) => {
    const provider = await Provider.findById(providerId, null, { session }).lean();
    if (provider?.account_status !== PROVIDER_ACCOUNT_STATUSES.ACTIVE) {
      throw new AppError("An active provider account is required for payout.", 403, "PAYOUT_PROVIDER_INACTIVE");
    }
    const destinationRef = resolveProviderDestination(provider);
    if (!destinationRef) {
      throw new AppError("Configure a payout destination before requesting a payout.", 409, "PAYOUT_DESTINATION_REQUIRED");
    }

    const filter = availableEarningsFilter(providerId);
    const earnings = await Earnings.find(filter, null, { session }).sort({ created_at: 1, _id: 1 }).lean();
    const availableCents = earnings.reduce((sum, earning) => sum + availableEarningCents(earning), 0);

    if (requestedCents > availableCents) {
      throw new AppError(
        `Requested amount (LKR ${amount.toLocaleString()}) exceeds available balance (LKR ${(availableCents / 100).toLocaleString()}).`,
        400,
        "INSUFFICIENT_AVAILABLE_BALANCE"
      );
    }

    const [created] = await Payout.create(
      [
        {
          provider_id: providerId,
          payout_amount: amount,
          currency,
          payout_method: method,
          destination_ref: destinationRef,
          payout_status: PAYOUT_STATUSES.AWAITING_APPROVAL,
          earning_allocations: []
        }
      ],
      { session }
    );

    let remainingCents = requestedCents;
    const payoutAllocations = [];

    for (const earning of earnings) {
      if (remainingCents <= 0) break;
      const docAvailableCents = availableEarningCents(earning);
      if (docAvailableCents <= 0) continue;

      const allocateCents = Math.min(docAvailableCents, remainingCents);
      const allocatedAmount = allocateCents / 100;

      const updated = await Earnings.updateOne(
        { _id: earning._id, earnings_status: EARNINGS_STATUSES.AVAILABLE },
        {
          $push: {
            allocations: {
              payout_id: created._id,
              amount: allocatedAmount,
              status: "RESERVED"
            }
          }
        },
        { session }
      );

      if (updated.modifiedCount !== 1) {
        throw new AppError("Available earnings changed. Refresh the balance and try again.", 409, "PAYOUT_BALANCE_CHANGED");
      }

      payoutAllocations.push({
        earnings_id: earning._id,
        amount: allocatedAmount
      });

      remainingCents -= allocateCents;
    }

    if (remainingCents !== 0) {
      throw new AppError("Unable to allocate requested payout amount. Refresh and try again.", 409, "PAYOUT_BALANCE_CHANGED");
    }

    await Payout.updateOne(
      { _id: created._id },
      { $set: { earning_allocations: payoutAllocations } },
      { session }
    );

    const updatedPayout = await Payout.findById(created._id, null, { session }).lean();
    return presentPayout(updatedPayout);
  });
}

async function releasePayoutAllocations(payoutId, session) {
  const earningsDocs = await Earnings.find({ "allocations.payout_id": payoutId }, null, { session });
  for (const doc of earningsDocs) {
    let changed = false;
    for (const alloc of doc.allocations) {
      if (String(alloc.payout_id) === String(payoutId) && alloc.status === "RESERVED") {
        alloc.status = "RELEASED";
        changed = true;
      }
    }
    if (changed) {
      if (doc.earnings_status !== EARNINGS_STATUSES.PAID_OUT) {
        doc.earnings_status = EARNINGS_STATUSES.AVAILABLE;
      }
      await doc.save({ session });
    }
  }
}

async function rejectPayout(payoutId, reason = "Rejected", session = null) {
  const run = async (txSession) => {
    const payout = await Payout.findById(payoutId, null, { session: txSession });
    if (!payout) {
      throw new AppError("Payout not found.", 404, "PAYOUT_NOT_FOUND");
    }
    payout.payout_status = PAYOUT_STATUSES.REJECTED;
    if (reason) payout.failure_reason = reason;
    await payout.save({ session: txSession });

    await releasePayoutAllocations(payout._id, txSession);
    return presentPayout(payout.toObject());
  };

  if (session) return run(session);
  return Payout.db.transaction(run);
}

async function getPayoutHistory(providerId, filters = {}) {
  if (!providerId) throw new AppError("Provider profile is required.", 403, "PAYOUT_PROVIDER_REQUIRED");
  const query = { provider_id: providerId };
  if (filters.status && filters.status !== "All Statuses") {
    query.payout_status = filters.status;
  }
  if (filters.search) {
    const escaped = String(filters.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    query.payout_reference = { $regex: escaped, $options: "i" };
  }

  const rangeStart = getDateRangeStart(filters.dateRange);
  if (rangeStart) {
    query.created_at = { $gte: rangeStart };
  }

  const sortDir = filters.sort === "oldest" ? 1 : -1;
  const items = await Payout.find(query).sort({ created_at: sortDir }).lean();

  const totalSuccessful = items
    .filter((i) => i.payout_status === PAYOUT_STATUSES.SUCCESSFUL)
    .reduce((s, i) => s + (Number(i.payout_amount) || 0), 0);

  const currentlyProcessing = items
    .filter((i) =>
      [
        PAYOUT_STATUSES.PENDING,
        PAYOUT_STATUSES.AWAITING_APPROVAL,
        PAYOUT_STATUSES.APPROVED,
        PAYOUT_STATUSES.PROCESSING
      ].includes(i.payout_status)
    )
    .reduce((s, i) => s + (Number(i.payout_amount) || 0), 0);

  const unresolvedCount = items.filter((i) =>
    [
      PAYOUT_STATUSES.PENDING,
      PAYOUT_STATUSES.AWAITING_APPROVAL,
      PAYOUT_STATUSES.REQUIRES_REVIEW,
      PAYOUT_STATUSES.FAILED,
      PAYOUT_STATUSES.REJECTED
    ].includes(i.payout_status)
  ).length;

  return {
    items: items.map(presentPayout),
    summary: {
      totalSuccessful,
      currentlyProcessing,
      unresolvedCount
    }
  };
}

async function getPayoutById(payoutId, providerId) {
  if (!providerId) throw new AppError("Provider profile is required.", 403, "PAYOUT_PROVIDER_REQUIRED");
  if (!/^[0-9a-f]{24}$/i.test(payoutId)) return null;
  const payout = await Payout.findOne({ _id: payoutId, provider_id: providerId }).lean();
  if (!payout) return null;

  const relatedEarnings = await Earnings.find({ "allocations.payout_id": payout._id, provider_id: providerId })
    .select("booking_id earnings_amount currency earnings_status allocations")
    .lean();

  return {
    payout: presentPayout(payout),
    relatedEarnings,
    timeline: [
      {
        step: "Payout Record Created",
        description: "Payout request record was created.",
        timestamp: payout.created_at,
        completed: true,
        color: "#F97316"
      },
      {
        step: "Eligibility Validated",
        description: "Provider eligibility and balance were verified.",
        timestamp: payout.created_at,
        completed: true,
        color: "#F97316"
      },
      {
        step:
          payout.payout_status === PAYOUT_STATUSES.SUCCESSFUL
            ? "Payout Successful"
            : `Status: ${payout.payout_status}`,
        description: "Latest verified payout state.",
        timestamp: payout.completed_at || payout.updated_at,
        completed: payout.payout_status === PAYOUT_STATUSES.SUCCESSFUL,
        color: payout.payout_status === PAYOUT_STATUSES.SUCCESSFUL ? "#16A34A" : "#F97316"
      }
    ]
  };
}

module.exports = {
  getProviderEarningsSummary,
  getEligibility,
  getDashboard,
  requestPayout,
  releasePayoutAllocations,
  rejectPayout,
  getPayoutHistory,
  getPayoutById
};
