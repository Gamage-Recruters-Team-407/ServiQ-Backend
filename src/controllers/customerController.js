const fs = require("fs/promises");
const { customerService } = require("../services/customerService");
const { AppError } = require("../utils/authUtils");

function createCustomerController(service = customerService) {
  return {
    getProfile: async (req, res, next) => {
      try {
        const userId = req.user._id;
        const result = await service.getCustomerProfile(userId);
        return res.status(200).json({
          success: true,
          message: "Profile retrieved successfully.",
          data: result
        });
      } catch (error) {
        return next(error);
      }
    },

    updateProfile: async (req, res, next) => {
      try {
        const userId = req.user._id;
        const result = await service.updateCustomerProfile(userId, req.validatedBody);
        return res.status(200).json({
          success: true,
          message: "Profile updated successfully.",
          data: result
        });
      } catch (error) {
        return next(error);
      }
    },

    uploadPhoto: async (req, res, next) => {
      try {
        if (!req.file) throw new AppError("Choose a photo to upload.", 400, "PHOTO_REQUIRED");
        const data = await service.updateCustomerPhoto(req.user._id, `/uploads/customers/${req.file.filename}`);
        return res.status(200).json({ success: true, message: "Profile photo updated successfully.", data });
      } catch (error) {
        if (req.file) await fs.unlink(req.file.path).catch(() => {}); // do not keep a file that was not saved
        return next(error);
      }
    },

    deleteAccount: async (req, res, next) => {
      try {
        const userId = req.user._id;
        const result = await service.deleteCustomerAccount(userId);
        return res.status(200).json({
          success: true,
          message: result.message
        });
      } catch (error) {
        return next(error);
      }
    }
  };
}

const customerController = createCustomerController();
module.exports = { createCustomerController, customerController };