const adminDashboardService = require("../services/adminDashboard.service");

async function getDashboardSummary(req, res) {
  const summary = await adminDashboardService.getDashboardSummary();
  res.status(200).json({
    success: true,
    data: summary
  });
}

module.exports = { getDashboardSummary };
