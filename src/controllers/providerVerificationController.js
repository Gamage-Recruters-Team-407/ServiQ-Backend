const { providerVerificationService } = require("../services/providerVerificationService");

function createProviderVerificationController(service = providerVerificationService) {
  return {
    getMine: async (req, res, next) => {
      try {
        const data = await service.getMyVerification(req.user._id);
        return res.status(200).json({ success: true, message: "Verification status retrieved successfully.", data });
      } catch (error) {
        return next(error);
      }
    },
      myDocument: async (req, res, next) => {
      try {
        const { absPath, filename } = await service.getMyDocumentFile(req.user._id, req.params.docId);
        res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
        res.setHeader("Cache-Control", "private, no-store");
        return res.sendFile(absPath);
      } catch (error) {
        return next(error);
      }
    },
    submit: async (req, res, next) => {
      try {
        const data = await service.submitVerification(req.user._id, req.files);
        return res.status(201).json({ success: true, message: "Documents submitted for review.", data });
      } catch (error) {
        return next(error);
      }
    }
  };
}

const providerVerificationController = createProviderVerificationController();
module.exports = { createProviderVerificationController, providerVerificationController };