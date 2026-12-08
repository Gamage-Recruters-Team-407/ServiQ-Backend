const express = require("express");
const crypto = require("crypto");
const { z } = require("zod");
const adminDashboardController = require("../controllers/adminDashboard.controller");
const adminUserController = require("../controllers/adminUser.controller");
const { categoryController } = require("../controllers/categoryController");
const { serviceController } = require("../controllers/serviceController");
const adminAuditLogController = require("../controllers/adminAuditLog.controller");
const adminServiceOversightController = require("../controllers/adminServiceOversight.controller");
const { authenticate, authorizeRoles } = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");
const {
  objectIdSchema,
  dashboardSummaryQuerySchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema,
  listAuditLogsQuerySchema,
  listServicesQuerySchema,
  updateServiceStatusSchema,
  listCategoriesQuerySchema,
  updateCategoryStatusSchema,
  validateRequest
} = require("../validators/admin.validator");
const {
  categoryIdParamSchema,
  updateCategoryStatusSchema,
  validateSource
} = require("../validations/categoryValidation");
const {
  serviceIdParamSchema,
  updateServiceStatusSchema
} = require("../validations/serviceValidation");

const router = express.Router();

function attachCorrelationId(req, res, next) {
  const existing =
    req.correlationId ||
    req.requestId ||
    req.headers["x-correlation-id"] ||
    req.headers["x-request-id"];
  const correlationId =
    existing ||
    (typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  req.correlationId = correlationId;
  res.setHeader("X-Correlation-Id", correlationId);
  next();
}

router.use(attachCorrelationId, authenticate, authorizeRoles(USER_ROLES.ADMIN));

const userIdParamSchema = z.object({ userId: objectIdSchema });
const providerIdParamSchema = z.object({ providerId: objectIdSchema });
const serviceIdParamSchema = z.object({ serviceId: objectIdSchema });
const categoryIdParamSchema = z.object({ categoryId: objectIdSchema });

router.get("/provider-booking-counts", adminUserController.getProviderBookingCounts);
router.get("/provider-category-names", adminUserController.getProviderCategoryNames);
router.get(
  "/dashboard/summary",
  validateRequest(dashboardSummaryQuerySchema, "query"),
  adminDashboardController.getDashboardSummary
);

router.get(
  "/audit-logs",
  validateRequest(listAuditLogsQuerySchema, "query"),
  adminAuditLogController.listAuditLogs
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

// Dev 4: Admin service & category status oversight endpoints
router.patch(
  "/categories/:id/status",
  validateSource(categoryIdParamSchema, "params"),
  validateSource(updateCategoryStatusSchema, "body"),
  categoryController.updateCategoryStatus
);

router.patch(
  "/services/:id/status",
  validateSource(serviceIdParamSchema, "params"),
  validateSource(updateServiceStatusSchema, "body"),
  serviceController.updateServiceStatus
);

router.get(
  "/services",
  validateRequest(listServicesQuerySchema, "query"),
  adminServiceOversightController.listServices
);

router.patch(
  "/services/:serviceId/status",
  validateRequest(serviceIdParamSchema, "params"),
  validateRequest(updateServiceStatusSchema, "body"),
  adminServiceOversightController.updateServiceStatus
);

router.get(
  "/categories",
  validateRequest(listCategoriesQuerySchema, "query"),
  adminServiceOversightController.listCategories
);

router.patch(
  "/categories/:categoryId/status",
  validateRequest(categoryIdParamSchema, "params"),
  validateRequest(updateCategoryStatusSchema, "body"),
  adminServiceOversightController.updateCategoryStatus
);

module.exports = router;
