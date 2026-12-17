const Earnings = require("../models/Earnings");
const Payout = require("../models/Payout");
const Provider = require("../models/Provider");
const User = require("../models/User");
const AppError = require("../utils/AppError");
const { recordAuditLog } = require("../utils/auditLogger");
const { getDefaultService, notifySafely } = require("./notification.service");
const {
  PAYOUT_STATUSES,
  EARNINGS_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  AUDIT_EVENT_TYPES,
  NOTIFICATION_EVENT_TYPES
} = require("../constants/enums");

const PAYOUT_SUMMARY_STATUSES = [
  PAYOUT_STATUSES.PENDING,
  PAYOUT_STATUSES.AWAITING_APPROVAL,
  PAYOUT_STATUSES.PROCESSING,
  PAYOUT_STATUSES.FAILED,
  PAYOUT_STATUSES.REQUIRES_REVIEW
];

const PAYOUT_REVIEW_ACTIONS = {
  submit_for_approval: { from: PAYOUT_STATUSES.PENDING, to: PAYOUT_STATUSES.AWAITING_APPROVAL, auditAction: "PAYOUT_SUBMITTED_FOR_APPROVAL" },
  approve: { from: PAYOUT_STATUSES.AWAITING_APPROVAL, to: PAYOUT_STATUSES.APPROVED, auditAction: "PAYOUT_APPROVED" },
  reject: { from: PAYOUT_STATUSES.AWAITING_APPROVAL, to: PAYOUT_STATUSES.REJECTED, auditAction: "PAYOUT_REJECTED" }
};

const REPORTS = {
  payouts: {
    model: Payout,
    statusField: "payout_status",
    dateField: "created_at",
    fields: "payout_reference provider_id payout_amount currency payout_status payout_method created_at initiated_at completed_at"
  },
  earnings: {
    model: Earnings,
    statusField: "earnings_status",
    dateField: "calculated_at",
    fields: "provider_id booking_id payout_id transaction_amount commission_amount earnings_amount adjustment_amount currency earnings_status calculated_at"
  }
};

const providerDetails = {
  path: "provider_id",
  model: Provider,
  select: "provider_type business_information.business_name user_id",
  populate: { path: "user_id", model: User, select: "first_name last_name" },
  transform: (provider, id) => {
    const person = provider?.user_id;
    const personalName = [person?.first_name, person?.last_name].filter(Boolean).join(" ");
    const businessName = provider?.business_information?.business_name;
    return { id: String(id), name: (provider?.provider_type === "Business" && businessName) || personalName || null };
  }
};

function buildFilter({ providerId, payoutId, status, from, to, search }, report) {
  const filter = {};
  if (providerId) filter.provider_id = providerId;
  if (payoutId) filter.payout_id = payoutId;
  if (status) filter[report.statusField] = status;
  if (search) filter.payout_reference = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (from || to) {
    const range = {};
    if (from) range.$gte = new Date(`${from}T00:00:00+05:30`);
    if (to) {
      const nextDay = new Date(`${to}T00:00:00+05:30`);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      range.$lt = nextDay;
    }
    filter[report.dateField] = range;
  }
  return filter;
}

async function listFinanceRecords(kind, query) {
  const report = REPORTS[kind];
  const { page, limit, sortOrder } = query;
  const direction = sortOrder === "asc" ? 1 : -1;
  const filter = buildFilter(query, report);
  const counts = kind === "payouts" ? payoutStatusCounts(query, report) : undefined;
  const [records, total, statusCounts] = await Promise.all([
    report.model.find(filter).select(report.fields).populate(providerDetails)
      .sort({ [report.dateField]: direction, _id: direction }).skip((page - 1) * limit).limit(limit).lean(),
    report.model.countDocuments(filter),
    counts
  ]);
  if (kind === "earnings" && !query.payoutId) await attachLinkedPayouts(records);
  return { records, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }, statusCounts };
}

async function attachLinkedPayouts(records) {
  const ids = [...new Set(records.flatMap((record) => record.payout_id ? [String(record.payout_id)] : []))];
  if (!ids.length) return;

  const payouts = await Payout.find({ _id: { $in: ids } })
    .select("provider_id payout_reference payout_status").lean();
  const byId = new Map(payouts.map((payout) => [String(payout._id), payout]));
  for (const record of records) {
    const payout = byId.get(String(record.payout_id));
    if (payout && String(payout.provider_id) === record.provider_id?.id) {
      record.linked_payout = { id: String(payout._id), reference: payout.payout_reference, status: payout.payout_status };
    }
  }
}

async function payoutStatusCounts(query, report) {
  const filter = buildFilter({ ...query, status: undefined }, report);
  const counts = await Promise.all(PAYOUT_SUMMARY_STATUSES.map((status) =>
    report.model.countDocuments({ ...filter, payout_status: status })
  ));
  return Object.fromEntries(PAYOUT_SUMMARY_STATUSES.map((status, index) => [status, counts[index]]));
}

async function getFinanceRecord(kind, id) {
  const report = REPORTS[kind];
  const fields = kind === "payouts" ? report.fields + " destination_ref failure_reason external_txn_ref" : report.fields;
  const record = await report.model.findById(id).select(fields).populate(providerDetails).lean();
  if (!record) throw new AppError("Record not found.", 404, "FINANCE_RECORD_NOT_FOUND");
  if (kind === "payouts") {
    const { destination_ref, failure_reason, ...details } = record;
    if (record.payout_status === PAYOUT_STATUSES.REJECTED) {
      details.rejection_reason = failure_reason || null;
    }
    if ([PAYOUT_STATUSES.FAILED, PAYOUT_STATUSES.REQUIRES_REVIEW].includes(record.payout_status)) {
      details.failure_reason = failure_reason || null;
    }
    if (PAYOUT_REVIEW_ACTIONS.approve.from === record.payout_status || PAYOUT_REVIEW_ACTIONS.submit_for_approval.from === record.payout_status) {
      details.eligibility = await getPayoutEligibility({ ...details, provider_id: details.provider_id?.id, destination_ref }, Earnings, Provider);
    }
    return details;
  }
  await attachLinkedPayouts([record]);
  return record;
}

async function getPayoutEligibility(payout, EarningsModel, ProviderModel, session) {
  const destinationConfigured = Boolean(payout.destination_ref?.trim());
  const requestedCents = Math.round(payout.payout_amount * 100);
  const amountValid = Number.isFinite(requestedCents) && requestedCents > 0;
  const provider = payout.provider_id
    ? await ProviderModel.findById(payout.provider_id, "account_status", { session }).lean()
    : null;
  const providerAccountStatus = provider?.account_status ?? null;
  const linkedEarnings = await EarningsModel.find({ payout_id: payout._id }, null, { session })
    .select("provider_id earnings_status earnings_amount currency").lean();
  const eligibleEarnings = linkedEarnings.filter((earning) =>
    String(earning.provider_id) === String(payout.provider_id) &&
    earning.currency === payout.currency &&
    earning.earnings_status === EARNINGS_STATUSES.AVAILABLE &&
    Number.isFinite(earning.earnings_amount) &&
    Math.round(earning.earnings_amount * 100) > 0
  );
  const totalCents = eligibleEarnings.reduce((sum, earning) => sum + Math.round(earning.earnings_amount * 100), 0);
  const shortfall = amountValid ? Math.max(0, requestedCents - totalCents) / 100 : null;
  const excess = amountValid ? Math.max(0, totalCents - requestedCents) / 100 : null;
  let issue = null;
  if (!destinationConfigured || !amountValid) {
    issue = "A positive amount and payout destination are required to continue.";
  } else if (providerAccountStatus !== PROVIDER_ACCOUNT_STATUSES.ACTIVE) {
    issue = "An active provider account is required to continue.";
  } else if (eligibleEarnings.length !== linkedEarnings.length) {
    issue = "Linked earnings must be available, have a positive amount, and match the payout provider and currency.";
  } else if (totalCents !== requestedCents) {
    issue = "The eligible linked earnings must equal the requested amount.";
  }
  return { destinationConfigured, providerAccountStatus, eligibleLinkedTotal: totalCents / 100, shortfall, excess, issue };
}

async function reviewPayout({ id, action, reason, req }, {
  PayoutModel = Payout,
  EarningsModel = Earnings,
  ProviderModel = Provider,
  auditLogger = recordAuditLog,
  notificationService = getDefaultService(),
  transaction = (operation) => PayoutModel.db.transaction(operation)
} = {}) {
  const actorId = req.user._id ?? req.user.id;
  if (!Object.hasOwn(PAYOUT_REVIEW_ACTIONS, action)) {
    throw new AppError("Invalid payout action.", 400, "INVALID_PAYOUT_ACTION");
  }
  const { from, to, auditAction } = PAYOUT_REVIEW_ACTIONS[action];
  const statusChanged = () => new AppError(`This payout is no longer ${from}.`, 409, "PAYOUT_STATUS_CHANGED");

  let affectedProviderId;
  const result = await transaction(async (session) => {
    const payout = await PayoutModel.findById(id, "payout_status provider_id payout_amount currency destination_ref", { session }).lean();
    if (!payout) throw new AppError("Payout not found.", 404, "FINANCE_RECORD_NOT_FOUND");
    affectedProviderId = payout.provider_id;
    if (payout.payout_status !== from) throw statusChanged();
    if (action !== "reject") {
      const { issue } = await getPayoutEligibility(payout, EarningsModel, ProviderModel, session);
      if (issue) throw new AppError(issue, 409, "PAYOUT_INELIGIBLE");
    }

    const update = { payout_status: to };
    if (action === "approve") update.approved_by = actorId;
    if (action === "reject") update.failure_reason = reason;
    const result = await PayoutModel.updateOne({ _id: id, payout_status: from }, { $set: update }, { session, runValidators: true });
    if (result.modifiedCount !== 1) throw statusChanged();

    let releasedEarningsCount;
    if (action === "reject") {
      const released = await EarningsModel.updateMany(
        { payout_id: id, provider_id: payout.provider_id, currency: payout.currency, earnings_status: EARNINGS_STATUSES.AVAILABLE },
        { $set: { payout_id: null } },
        { session }
      );
      releasedEarningsCount = released.modifiedCount;
    }

    await auditLogger({
      req,
      session,
      eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
      action: auditAction,
      resourceType: "Payout",
      resourceId: id,
      previousState: { payout_status: payout.payout_status },
      newState: action === "reject" ? { payout_status: to, released_earnings_count: releasedEarningsCount } : update,
      reason
    });
    return {
      _id: id,
      payout_status: to,
      ...(action === "reject" && { released_earnings_count: releasedEarningsCount })
    };
  });

  await notifySafely(async () => {
    const providerQuery = ProviderModel.findById(affectedProviderId);
    const provider = await (typeof providerQuery?.lean === "function"
      ? providerQuery.lean()
      : providerQuery);
    const approved = result.payout_status === PAYOUT_STATUSES.APPROVED;
    return {
      recipientId: provider?.user_id,
      eventType: NOTIFICATION_EVENT_TYPES.PAYOUT_UPDATE,
      relatedRecordId: String(result._id),
      title: approved ? "Payout request approved" : "Payout request rejected",
      message: approved
        ? "Your payout request was approved and is awaiting processing."
        : "Your payout request was rejected."
    };
  }, "payout", notificationService);

  return result;
}

module.exports = { listFinanceRecords, getFinanceRecord, reviewPayout };
