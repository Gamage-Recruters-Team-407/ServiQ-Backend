const { discoveryService } = require("../services/discoveryService");

function createDiscoveryController(service = discoveryService) {
  return {
    listCategories: async (req, res, next) => {
      try {
        const data = await service.getCategories(req.query);
        return res.status(200).json({ success: true, data });
      } catch (error) {
        return next(error);
      }
    },
    listServices: async (req, res, next) => {
      try {
        const result = await service.listServices(req.query);
        return res.status(200).json({
          success: true,
          data: result.items,
          meta: { pagination: result.pagination }
        });
      } catch (error) {
        return next(error);
      }
    },
    getServiceById: async (req, res, next) => {
      try {
        const data = await service.getServiceById(req.params.id);
        if (!data) return res.status(404).json({ success: false, message: "Service not found." });
        return res.status(200).json({ success: true, data });
      } catch (error) {
        return next(error);
      }
    },
    discoverProviders: async (req, res, next) => {
      try {
        const data = await service.discoverProviders(req.query);
        return res.status(200).json({ success: true, data });
      } catch (error) {
        return next(error);
      }
    }
  };
}

const discoveryController = createDiscoveryController();
module.exports = { createDiscoveryController, discoveryController };
