const Transaction = require("../models/Transaction");
const AppError = require("../utils/AppError");

const TRANSACTION_STATUSES = Transaction.schema.path("status").enumValues;
const LIST_FIELDS = "transaction_reference service_name provider_name amount currency status created_at";
const DETAIL_FIELDS = `${LIST_FIELDS} service_category confirmed_at`;
const SRI_LANKA_OFFSET = "+05:30";

function buildTransactionFilter({ search, status, from, to }) {
  const filter = {};
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(escaped, "i");
    filter.$or = [
      { transaction_reference: pattern },
      { service_name: pattern },
      { provider_name: pattern }
    ];
  }
  if (status) filter.status = status;
  if (from || to) {
    filter.created_at = {};
    if (from) filter.created_at.$gte = new Date(`${from}T00:00:00${SRI_LANKA_OFFSET}`);
    if (to) {
      const nextDay = new Date(`${to}T00:00:00${SRI_LANKA_OFFSET}`);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      filter.created_at.$lt = nextDay;
    }
  }
  return filter;
}

async function listTransactions(query, { TransactionModel = Transaction } = {}) {
  const { page = 1, limit = 20 } = query;
  const filter = buildTransactionFilter(query);
  const [transactions, total] = await Promise.all([
    TransactionModel.find(filter)
      .select(LIST_FIELDS)
      .sort({ created_at: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    TransactionModel.countDocuments(filter)
  ]);

  return { transactions, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

async function getTransaction(id, { TransactionModel = Transaction } = {}) {
  const transaction = await TransactionModel.findById(id).select(DETAIL_FIELDS).lean();
  if (!transaction) throw new AppError("Transaction not found.", 404, "TRANSACTION_NOT_FOUND");
  return transaction;
}

function countTransactionsNeedingAttention({ TransactionModel = Transaction } = {}) {
  return TransactionModel.countDocuments({ status: { $in: ["Pending Verification", "Failed"] } });
}

module.exports = { TRANSACTION_STATUSES, listTransactions, getTransaction, countTransactionsNeedingAttention };
