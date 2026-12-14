const Transaction = require("../models/Transaction");
const User = require("../models/User");
const AppError = require("../utils/AppError");

const TRANSACTION_STATUSES = Transaction.schema.path("status").enumValues;
const LIST_FIELDS = "transaction_reference user_id service_name service_category provider_name provider_city amount currency status created_at";
const DETAIL_FIELDS = `${LIST_FIELDS} confirmed_at`;
const SRI_LANKA_OFFSET = "+05:30";

function searchPattern(value) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

async function buildTransactionFilter({ search, category, from, to }, UserModel) {
  const filter = {};
  if (search) {
    const pattern = searchPattern(search);
    const customers = await UserModel.find({
      $and: search.split(/\s+/).map((word) => {
        const namePattern = searchPattern(word);
        return { $or: [{ first_name: namePattern }, { last_name: namePattern }] };
      })
    }).select("_id").lean();
    filter.$or = [
      { transaction_reference: pattern },
      { service_name: pattern },
      { provider_name: pattern },
      { user_id: { $in: customers.map((customer) => customer._id) } }
    ];
  }
  if (category) filter.service_category = category;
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

async function addCustomerNames(transactions, UserModel) {
  const userIds = [...new Set(transactions.flatMap(({ user_id }) => user_id ? [String(user_id)] : []))];
  const customers = userIds.length
    ? await UserModel.find({ _id: { $in: userIds } }).select("first_name last_name").lean()
    : [];
  const names = new Map(customers.map((user) => [String(user._id), [user.first_name, user.last_name].filter(Boolean).join(" ")]));
  return transactions.map(({ user_id, ...record }) => ({
    ...record,
    customer_name: names.get(String(user_id)) || null
  }));
}

async function listTransactions(query, { TransactionModel = Transaction, UserModel = User } = {}) {
  const { page = 1, limit = 20, status } = query;
  const summaryFilter = await buildTransactionFilter(query, UserModel);
  const filter = status ? { ...summaryFilter, status } : summaryFilter;
  const [transactions, groups, categories] = await Promise.all([
    TransactionModel.find(filter)
      .select(LIST_FIELDS)
      .sort({ created_at: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    TransactionModel.aggregate([
      { $match: summaryFilter },
      {
        $group: {
          _id: { status: "$status", currency: { $ifNull: ["$currency", "LKR"] } },
          amount: { $sum: "$amount" },
          count: { $sum: 1 }
        }
      },
      { $sort: { "_id.currency": 1, "_id.status": 1 } }
    ]),
    TransactionModel.distinct("service_category", { service_category: { $type: "string", $ne: "" } })
  ]);

  const summary = groups.map(({ _id, amount, count }) => ({ ..._id, amount, count }));
  const total = summary.reduce((count, group) => count + (!status || group.status === status ? group.count : 0), 0);
  return {
    transactions: await addCustomerNames(transactions, UserModel),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    summary,
    categories: categories.sort((a, b) => a.localeCompare(b))
  };
}

async function getTransaction(id, { TransactionModel = Transaction, UserModel = User } = {}) {
  const transaction = await TransactionModel.findById(id).select(DETAIL_FIELDS).lean();
  if (!transaction) throw new AppError("Transaction not found.", 404, "TRANSACTION_NOT_FOUND");
  const [detail] = await addCustomerNames([transaction], UserModel);
  return detail;
}

function countTransactionsNeedingAttention({ TransactionModel = Transaction } = {}) {
  return TransactionModel.countDocuments({ status: { $in: ["Pending Verification", "Failed"] } });
}

module.exports = { TRANSACTION_STATUSES, listTransactions, getTransaction, countTransactionsNeedingAttention };
