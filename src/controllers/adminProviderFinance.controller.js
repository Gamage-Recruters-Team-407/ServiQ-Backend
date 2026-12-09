const { listFinanceRecords, getFinanceRecord } = require("../services/adminProviderFinance.service");

function list(kind) {
  return async (req, res) => {
    const { records, pagination } = await listFinanceRecords(kind, req.validatedQuery);
    res.set("Cache-Control", "no-store").json({ success: true, data: records, pagination });
  };
}

function detail(kind) {
  return async (req, res) => {
    const record = await getFinanceRecord(kind, req.params.recordId);
    res.set("Cache-Control", "no-store").json({ success: true, data: record });
  };
}

module.exports = {
  listPayouts: list("payouts"),
  getPayout: detail("payouts"),
  listEarnings: list("earnings"),
  getEarning: detail("earnings")
};
