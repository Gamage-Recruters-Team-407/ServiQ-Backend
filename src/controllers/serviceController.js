const { serviceService } = require("../services/serviceService");

function createServiceController(service = serviceService) {
  async function listServices(req, res, next) {
    try {
      const query = req.validated?.query || req.query;
      const result = await service.listServices(query, req.user || null);
      return res.status(200).json({
        success: true,
        data: result.services,
        pagination: result.pagination
      });
    } catch (error) {
      return next(error);
    }
  }

  async function listMyServices(req, res, next) {
    try {
      const query = req.validated?.query || req.query;
      const result = await service.listMyServices(req.user._id, query);
      return res.status(200).json({
        success: true,
        data: result.services,
        provider_eligibility: result.provider_eligibility,
        pagination: result.pagination
      });
    } catch (error) {
      return next(error);
    }
  }

  async function listProviderServices(req, res, next) {
    try {
      const providerId = req.validated?.params?.providerId || req.params.providerId;
      const query = req.validated?.query || req.query;
      const result = await service.listProviderServices(providerId, query, req.user || null);
      return res.status(200).json({
        success: true,
        data: result.services,
        pagination: result.pagination
      });
    } catch (error) {
      return next(error);
    }
  }

  async function getServiceById(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const item = await service.getServiceById(id, req.user || null);
      return res.status(200).json({
        success: true,
        data: item
      });
    } catch (error) {
      return next(error);
    }
  }

  async function createService(req, res, next) {
    try {
      const body = req.validated?.body || req.validatedBody || req.body;
      const item = await service.createService(body, req.user, req);
      return res.status(201).json({
        success: true,
        message: "Service created successfully",
        data: item
      });
    } catch (error) {
      return next(error);
    }
  }

  async function updateService(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const body = req.validated?.body || req.validatedBody || req.body;
      const item = await service.updateService(id, body, req.user, req);
      return res.status(200).json({
        success: true,
        message: "Service updated successfully",
        data: item
      });
    } catch (error) {
      return next(error);
    }
  }

  async function updateServiceStatus(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const body = req.validated?.body || req.validatedBody || req.body;
      const item = await service.updateServiceStatus(id, body, req.user, req);
      return res.status(200).json({
        success: true,
        message: "Service status updated successfully",
        data: item
      });
    } catch (error) {
      return next(error);
    }
  }

  async function deleteService(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const result = await service.deleteService(id, req.user, req);
      return res.status(200).json({
        success: true,
        message: result.message,
        data: result
      });
    } catch (error) {
      return next(error);
    }
  }

  return {
    listServices,
    listMyServices,
    listProviderServices,
    getServiceById,
    createService,
    updateService,
    updateServiceStatus,
    deleteService
  };
}

const serviceController = createServiceController();

module.exports = {
  createServiceController,
  serviceController
};
