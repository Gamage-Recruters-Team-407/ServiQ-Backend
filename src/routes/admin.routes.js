const express = require("express");
const { z } = require("zod");
const adminDashboardController = require("../controllers/adminDashboard.controller");
const adminUserController = require("../controllers/adminUser.controller");
const analyticsController = require("../controllers/analytics.controller");
const { authenticate, authorizeRoles } = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");
const {
  objectIdSchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema,
  validateRequest
} = require("../validators/admin.validator");
const {
  analyticsQuerySchema,
  analyticsExportSchema
} = require("../validators/analytics.validator");

const router = express.Router();

router.use(authenticate, authorizeRoles(USER_ROLES.ADMIN));

const userIdParamSchema = z.object({ userId: objectIdSchema });
const providerIdParamSchema = z.object({ providerId: objectIdSchema });

router.get("/dashboard/summary", adminDashboardController.getDashboardSummary);

router.get(
  "/analytics/overview",
  validateRequest(analyticsQuerySchema, "query"),
  analyticsController.getOverview
);

router.get(
  "/analytics/bookings",
  validateRequest(analyticsQuerySchema, "query"),
  analyticsController.getBookingReport
);

router.get(
  "/analytics/financials",
  validateRequest(analyticsQuerySchema, "query"),
  analyticsController.getFinancialReport
);

router.get(
  "/analytics/operations",
  validateRequest(analyticsQuerySchema, "query"),
  analyticsController.getOperationalReport
);

router.get(
  "/analytics/export",
  validateRequest(analyticsExportSchema, "query"),
  analyticsController.exportCsv
);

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
