const adminAuditLogService = require("../services/adminAuditLog.service");

async function listAuditLogs(req, res) {
  const result = await adminAuditLogService.listAuditLogs(req.validatedQuery);
  res.status(200).json({
    success: true,
    data: result.logs,
    pagination: result.pagination,
    summary: result.summary
  });
}

module.exports = {
  listAuditLogs
};
