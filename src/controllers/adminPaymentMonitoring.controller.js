const monitoring = require("../services/adminPaymentMonitoring.service");

async function listTransactions(req, res) {
  const { transactions, pagination } = await monitoring.listTransactions(req.validatedQuery);
  res.set("Cache-Control", "no-store").json({ success: true, data: transactions, pagination });
}

async function getTransaction(req, res) {
  const transaction = await monitoring.getTransaction(req.params.transactionId);
  res.set("Cache-Control", "no-store").json({ success: true, data: transaction });
}

module.exports = { listTransactions, getTransaction };
