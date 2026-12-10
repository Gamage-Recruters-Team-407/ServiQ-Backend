const analyticsService = require("../services/analytics.service");

async function getOverview(req, res, next) {
  try {
    const data = await analyticsService.getOverviewAnalytics(req.query);
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function getBookingReport(req, res, next) {
  try {
    const data = await analyticsService.getBookingReports(req.query);
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function getFinancialReport(req, res, next) {
  try {
    const data = await analyticsService.getFinancialReports(req.query);
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function getOperationalReport(req, res, next) {
  try {
    const data = await analyticsService.getOperationalReports(req.query);
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function exportCsv(req, res, next) {
  try {
    const reportType = req.query.reportType || "overview";
    const csv = await analyticsService.exportAnalyticsCsv(reportType, req.query);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="serviq-${reportType}-report.csv"`
    );
    res.status(200).send(csv);
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getOverview,
  getBookingReport,
  getFinancialReport,
  getOperationalReport,
  exportCsv
};
