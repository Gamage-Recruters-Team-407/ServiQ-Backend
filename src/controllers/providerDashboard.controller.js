const { getProviderDashboardSummary } = require("../services/providerDashboard.service");
const { AppError } = require("../utils/authUtils");

function createProviderDashboardController(service = { getProviderDashboardSummary }) {
  return {
    getDashboardSummary: async (req, res, next) => {
      try {
        const userId = req.user?._id || req.user?.id;
        if (!userId) {
          throw new AppError("Authentication required.", 401, "UNAUTHORIZED");
        }
        const data = await service.getProviderDashboardSummary(userId, {
          period: req.query?.period,
          refresh: req.query?.refresh
        });
        return res.status(200).json({
          success: true,
          message: "Provider dashboard retrieved successfully.",
          data
        });
      } catch (error) {
        return next(error);
      }
    }
  };
}

const providerDashboardController = createProviderDashboardController();

module.exports = {
  createProviderDashboardController,
  providerDashboardController
};
