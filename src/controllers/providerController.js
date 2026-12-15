const { providerService } = require("../services/providerService");
const { providerCompareService } = require("../services/providerCompareService");
const { AppError } = require("../utils/authUtils");

function createProviderController(service = providerService, compareService = providerCompareService) {
  return {
        listCategories: async (req, res, next) => {
      try {
        const data = await service.listServiceCategories();
        return res.status(200).json({ success: true, message: "Service categories retrieved successfully.", data });
      } catch (error) {
        return next(error);
      }
    },
    getMyProfile: async (req, res, next) => {
      try {
        const data = await service.getMyProfile(req.user._id);
        return res.status(200).json({ success: true, message: "Provider profile retrieved successfully.", data });
      } catch (error) {
        return next(error);
      }
    },

    updateMyProfile: async (req, res, next) => {
      try {
        const data = await service.updateMyProfile(req.user._id, req.validatedBody);
        return res.status(200).json({ success: true, message: "Provider profile updated successfully.", data });
      } catch (error) {
        return next(error);
      }
    },

    uploadPhoto: async (req, res, next) => {
      try {
        if (!req.file) throw new AppError("Choose a photo to upload.", 400, "PHOTO_REQUIRED");
        const data = await service.updateProfileImage(req.user._id, `/uploads/providers/${req.file.filename}`);
        return res.status(200).json({ success: true, message: "Profile photo updated successfully.", data });
      } catch (error) {
        return next(error);
      }
    },

    getPublicProfile: async (req, res, next) => {
      try {
        const data = await service.getPublicProfile(req.params.id, req.user);
        return res.status(200).json({ success: true, message: "Provider retrieved successfully.", data });
      } catch (error) {
        return next(error);
      }
    },

    // Dev6: compare providers by ids (service / price / rating / experience / availability)
    compareProviders: async (req, res, next) => {
      try {
        const ids = String(req.query.ids || "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean);

        const data = await compareService.compareProviders(ids);
        return res.status(200).json({
          success: true,
          message: "Providers compared successfully.",
          data
        });
      } catch (error) {
        return next(error);
      }
    }
  };
}

const providerController = createProviderController();
module.exports = { createProviderController, providerController };