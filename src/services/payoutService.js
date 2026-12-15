const Payout = require("../models/Payout");
const Earnings = require("../models/Earnings");
const Provider = require("../models/Provider");
const {
  EARNINGS_STATUSES,
  PAYOUT_METHODS,
  PAYOUT_STATUSES
} = require("../constants/enums");

const MIN_PAYOUT_AMOUNT = 500;

function normalizePayoutMethod(input) {
  if (!input) return PAYOUT_METHODS.BANK_TRANSFER;
  const allowed = Object.values(PAYOUT_METHODS);
  if (allowed.includes(input)) return input;
  if (typeof input === "string" && input.toLowerCase().includes("bank")) {
    return PAYOUT_METHODS.BANK_TRANSFER;
  }
  throw new Error(`Unsupported payout method: ${input}`);
}

function getEarningStatus(doc) {
  return doc?.earnings_status ?? doc?.status;
}

function getEarningAmount(doc) {
  return Number(doc?.net_earnings ?? doc?.earnings_amount ?? doc?.amount ?? 0) || 0;
}

function setEarningStatusAndLink(doc, nextStatus, payoutId = null) {
  if ("earnings_status" in doc || doc.earnings_status !== undefined) {
    doc.earnings_status = nextStatus;
  }
  if ("status" in doc || doc.status !== undefined || doc.earnings_status === undefined) {
    doc.status = nextStatus;
  }
  if (payoutId) {
    doc.payout_id = payoutId;
  }
}

function resolveProviderDestination(provider, payload = {}) {
  if (payload.destination_ref) {
    return String(payload.destination_ref).trim();
  }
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
  for (const doc of docs) {
    const amount = getEarningAmount(doc);
    const status = getEarningStatus(doc);
    result.totalRecordedEarnings += amount;

    if (status === EARNINGS_STATUSES.AVAILABLE) {
      result.availableForPayout += amount;
      result.availableDocs.push(doc);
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

  return result;
}

async function getEligibility(providerId) {
  const reasons = [];
  let provider = null;

  if (providerId) {
    provider = await Provider.findById(providerId).lean().catch(() => null);
  }

  const earnings = await getProviderEarningsSummary(providerId);
  const destinationRef = resolveProviderDestination(provider);

  if (provider && provider.account_status && provider.account_status !== "Active") {
    reasons.push(`Provider account status is ${provider.account_status}.`);
  }

  if (earnings.availableForPayout < MIN_PAYOUT_AMOUNT) {
    reasons.push(
      `Minimum payout amount is LKR ${MIN_PAYOUT_AMOUNT.toLocaleString()}.`
    );
  }

  return {
    eligible: reasons.length === 0,
    minPayoutAmount: MIN_PAYOUT_AMOUNT,
    availableForPayout: earnings.availableForPayout,
    destinationConfigured: Boolean(destinationRef),
    destinationRef,
    reasons
  };
}

async function getDashboard(providerId, months = 6) {
  const earnings = await getProviderEarningsSummary(providerId);
  const eligibility = await getEligibility(providerId);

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
    recentPayouts: payouts.slice(0, 5)
  };
}

async function requestPayout(providerId, payload = {}) {
  const amount = Number(payload.payout_amount);
  if (!providerId) {
    throw new Error("Provider ID is required to request a payout.");
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Payout amount must be a positive number.");
  }

  const provider = await Provider.findById(providerId).lean().catch(() => null);
  const eligibility = await getEligibility(providerId);

  if (!eligibility.eligible) {
    throw new Error(eligibility.reasons[0] || "Provider is not eligible for payout.");
  }
  if (amount < MIN_PAYOUT_AMOUNT) {
    throw new Error(`Minimum payout amount is LKR ${MIN_PAYOUT_AMOUNT}.`);
  }
  if (amount > eligibility.availableForPayout) {
    throw new Error("Requested payout amount exceeds available balance.");
  }

  const method = normalizePayoutMethod(payload.payout_method);
  const destinationRef = resolveProviderDestination(provider, payload);

  const created = await Payout.create({
    provider_id: providerId,
    payout_amount: amount,
    currency: String(payload.currency || "LKR").toUpperCase(),
    payout_method: method,
    destination_ref: destinationRef,
    payout_status: PAYOUT_STATUSES.PENDING,
    initiated_at: new Date()
  });

  let remaining = amount;
  const availableDocs = await Earnings.find({
    provider_id: providerId,
    $or: [
      { earnings_status: EARNINGS_STATUSES.AVAILABLE },
      { status: EARNINGS_STATUSES.AVAILABLE }
    ]
  }).sort({ created_at: 1 });

  for (const doc of availableDocs) {
    if (remaining <= 0) break;
    const docAmt = getEarningAmount(doc);
    if (docAmt <= 0) continue;

    if (docAmt <= remaining) {
      setEarningStatusAndLink(doc, EARNINGS_STATUSES.PAID_OUT, created._id);
      await doc.save();
      remaining -= docAmt;
    } else {
      const leftover = docAmt - remaining;
      if (doc.net_earnings != null) doc.net_earnings = leftover;
      if (doc.earnings_amount != null) doc.earnings_amount = leftover;
      if (doc.amount != null && doc.earnings_amount == null && doc.net_earnings == null) {
        doc.amount = leftover;
      }
      await doc.save();

      const splitPayload = {
        provider_id: providerId,
        booking_id: doc.booking_id,
        earnings_amount: remaining,
        net_earnings: remaining,
        payout_id: created._id,
        created_at: doc.created_at || new Date(),
        updated_at: new Date()
      };
      if ("earnings_status" in doc || doc.earnings_status !== undefined) {
        splitPayload.earnings_status = EARNINGS_STATUSES.PAID_OUT;
      }
      if ("status" in doc || doc.status !== undefined || splitPayload.earnings_status === undefined) {
        splitPayload.status = EARNINGS_STATUSES.PAID_OUT;
      }

      await Earnings.create(splitPayload);
      remaining = 0;
    }
  }

  return created;
}

async function getPayoutHistory(providerId, filters = {}) {
  const query = {};
  if (providerId) query.provider_id = providerId;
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
      PAYOUT_STATUSES.FAILED
    ].includes(i.payout_status)
  ).length;

  return {
    items,
    summary: {
      totalSuccessful,
      currentlyProcessing,
      unresolvedCount
    }
  };
}

async function getPayoutById(payoutId, providerId = null) {
  const filter = providerId ? { _id: payoutId, provider_id: providerId } : { _id: payoutId };
  const payout = await Payout.findOne(filter).lean().catch(() => null);
  if (!payout) return null;

  const relatedEarnings = await Earnings.find({ payout_id: payout._id }).lean().catch(() => []);

  return {
    payout,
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
  getPayoutHistory,
  getPayoutById
};