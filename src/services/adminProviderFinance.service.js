const Earnings = require("../models/Earnings");
const Payout = require("../models/Payout");
const Provider = require("../models/Provider");
const User = require("../models/User");
const AppError = require("../utils/AppError");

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

function buildFilter({ providerId, status, from, to }, report) {
  const filter = {};
  if (providerId) filter.provider_id = providerId;
  if (status) filter[report.statusField] = status;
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
  const { page, limit } = query;
  const filter = buildFilter(query, report);
  const [records, total] = await Promise.all([
    report.model.find(filter).select(report.fields).populate(providerDetails)
      .sort({ [report.dateField]: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    report.model.countDocuments(filter)
  ]);
  return { records, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

async function getFinanceRecord(kind, id) {
  const report = REPORTS[kind];
  const record = await report.model.findById(id).select(report.fields).populate(providerDetails).lean();
  if (!record) throw new AppError("Record not found.", 404, "FINANCE_RECORD_NOT_FOUND");
  return record;
}

module.exports = { listFinanceRecords, getFinanceRecord };
