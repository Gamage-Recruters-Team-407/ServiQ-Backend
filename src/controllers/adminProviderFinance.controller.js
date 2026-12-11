const { listFinanceRecords, getFinanceRecord, reviewPayout } = require("../services/adminProviderFinance.service");

function list(kind) {
  return async (req, res) => {
    const { records, pagination, statusCounts } = await listFinanceRecords(kind, req.validatedQuery);
    res.set("Cache-Control", "no-store").json({ success: true, data: records, pagination, statusCounts });
  };
}

function detail(kind) {
  return async (req, res) => {
    const record = await getFinanceRecord(kind, req.params.recordId);
    res.set("Cache-Control", "no-store").json({ success: true, data: record });
  };
}

async function listPayoutEarnings(req, res) {
  const { records, pagination } = await listFinanceRecords("earnings", {
    ...req.validatedQuery,
    payoutId: req.params.recordId
  });
  res.set("Cache-Control", "no-store").json({ success: true, data: records, pagination });
}

async function review(req, res) {
  const data = await reviewPayout({ id: req.params.recordId, ...req.body, req });
  res.set("Cache-Control", "no-store").json({ success: true, data });
}

module.exports = {
  listPayouts: list("payouts"),
  getPayout: detail("payouts"),
  listPayoutEarnings,
  reviewPayout: review,
  listEarnings: list("earnings"),
  getEarning: detail("earnings")
};
