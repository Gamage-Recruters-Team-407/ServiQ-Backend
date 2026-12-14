const { publicProviderService } = require("../services/publicproviderService");

function createPublicProviderController(service = publicProviderService) {
  return {
    getCustomerProviderList: async (req, res, next) => {
      try {
        const providers = await service.getCustomerProviderList();
        return res.status(200).json({
          success: true,
          message: "Provider list retrieved successfully.",
          count: providers.length,
          data: providers
        });
      } catch (error) {
        return next(error);
      }
    }
  };
}

const publicProviderController = createPublicProviderController();
module.exports = { createPublicProviderController, publicProviderController };
