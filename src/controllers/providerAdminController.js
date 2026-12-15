const { providerAdminService } = require("../services/providerAdminService");

function createProviderAdminController(service = providerAdminService) {
  const ok = (res, message, data) => res.status(200).json({ success: true, message, data });
  return {
    list: async (req, res, next) => {
      try {
        return ok(res, "Providers retrieved successfully.", await service.listProviders(req.query));
      } catch (error) {
        return next(error);
      }
    },
    detail: async (req, res, next) => {
      try {
        return ok(res, "Provider retrieved successfully.", await service.getProviderDetail(req.params.id));
      } catch (error) {
        return next(error);
      }
    },
    document: async (req, res, next) => {
      try {
        const { absPath, filename } = await service.getDocumentFile(req.params.id, req.params.docId);
        res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
        return res.sendFile(absPath);
      } catch (error) {
        return next(error);
      }
    },
    review: async (req, res, next) => {
      try {
        const data = await service.reviewVerification(req.user, req.params.id, req.validatedBody);
        return ok(res, req.validatedBody.action === "approve" ? "Provider verified." : "Verification rejected.", data);
      } catch (error) {
        return next(error);
      }
    },
    changeStatus: async (req, res, next) => {
      try {
        return ok(res, "Provider status updated.", await service.changeStatus(req.user, req.params.id, req.validatedBody));
      } catch (error) {
        return next(error);
      }
    }
  };
}

const providerAdminController = createProviderAdminController();
module.exports = { createProviderAdminController, providerAdminController };