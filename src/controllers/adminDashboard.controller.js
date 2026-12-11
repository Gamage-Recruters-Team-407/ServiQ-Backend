const adminDashboardService = require("../services/adminDashboard.service");

async function getDashboardSummary(req, res) {
  const summary = await adminDashboardService.getDashboardSummary(undefined, {
    period: req.validatedQuery.period,
    actor: { type: "admin", userId: String(req.user._id ?? req.user.id) }
  });
  res.status(200).json({
    success: true,
    data: summary
  });
}

module.exports = { getDashboardSummary };
