const monitoring = require("../services/adminPaymentMonitoring.service");
const AppError = require("../utils/AppError");

async function listTransactions(req, res) {
  const { category } = req.query;
  if (category !== undefined && (typeof category !== "string" || category.trim().length > 150)) {
    throw new AppError("Enter a valid service category.", 400, "VALIDATION_ERROR");
  }
  const { transactions, pagination, summary, categories } = await monitoring.listTransactions({
    ...req.validatedQuery,
    category: category?.trim()
  });
  res.set("Cache-Control", "no-store").json({ success: true, data: transactions, pagination, summary, categories });
}

async function getTransaction(req, res) {
  const transaction = await monitoring.getTransaction(req.params.transactionId);
  res.set("Cache-Control", "no-store").json({ success: true, data: transaction });
}

module.exports = { listTransactions, getTransaction };
