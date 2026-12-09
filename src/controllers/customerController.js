const { customerService } = require("../services/customerService");

function createCustomerController(service = customerService) {
  return {
    getDashboard: async (req, res, next) => {
      try {
        const dashboard = await service.getDashboard(req.user);
        return res.status(200).json({ success: true, dashboard });
      } catch (error) {
        return next(error);
      }
    },

    getProfile: async (req, res, next) => {
      try {
        const profile = await service.getProfile(req.user);
        return res.status(200).json({ success: true, profile });
      } catch (error) {
        return next(error);
      }
    },

    updateProfile: async (req, res, next) => {
      try {
        const profile = await service.updateProfile(req.user, req.validatedBody);
        return res.status(200).json({
          success: true,
          message: "Your profile changes are saved.",
          profile
        });
      } catch (error) {
        return next(error);
      }
    }
  };
}

const customerController = createCustomerController();

module.exports = {
  createCustomerController,
  customerController
};
