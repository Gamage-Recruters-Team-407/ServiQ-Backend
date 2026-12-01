const express = require("express");
const { z } = require("zod");
const adminDashboardController = require("../controllers/adminDashboard.controller");
const adminUserController = require("../controllers/adminUser.controller");
const { authenticate, authorizeRoles } = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");
const {
  objectIdSchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema,
  validateRequest
} = require("../validators/admin.validator");

const router = express.Router();

router.use(authenticate, authorizeRoles(USER_ROLES.ADMIN));

const userIdParamSchema = z.object({ userId: objectIdSchema });
const providerIdParamSchema = z.object({ providerId: objectIdSchema });

router.get("/dashboard/summary", adminDashboardController.getDashboardSummary);

router.get(
  "/users",
  validateRequest(listUsersQuerySchema, "query"),
  adminUserController.listUsers
);

router.get(
  "/users/:userId",
  validateRequest(userIdParamSchema, "params"),
  adminUserController.getUserDetails
);

router.patch(
  "/users/:userId/status",
  validateRequest(userIdParamSchema, "params"),
  validateRequest(updateUserStatusSchema, "body"),
  adminUserController.updateUserStatus
);

router.patch(
  "/providers/:providerId/verification",
  validateRequest(providerIdParamSchema, "params"),
  validateRequest(reviewProviderVerificationSchema, "body"),
  adminUserController.reviewProviderVerification
);

module.exports = router;
