const express = require("express");
const crypto = require("crypto");
const { z } = require("zod");
const adminDashboardController = require("../controllers/adminDashboard.controller");
const adminUserController = require("../controllers/adminUser.controller");
const adminAuditLogController = require("../controllers/adminAuditLog.controller");
const adminPaymentMonitoring = require("../controllers/adminPaymentMonitoring.controller");
const adminProviderFinance = require("../controllers/adminProviderFinance.controller");
const adminServiceOversightController = require("../controllers/adminServiceOversight.controller");
const analyticsController = require("../controllers/analytics.controller");
const { authenticate, authorizeRoles } = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");
const {
  objectIdSchema,
  dashboardSummaryQuerySchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema,
  listPaymentTransactionsQuerySchema,
  listPayoutsQuerySchema,
  listEarningsQuerySchema,
  listAuditLogsQuerySchema,
  listServicesQuerySchema,
  updateServiceStatusSchema,
  listCategoriesQuerySchema,
  updateCategoryStatusSchema,
  validateRequest
} = require("../validators/admin.validator");
const {
  analyticsQuerySchema,
  analyticsExportSchema
} = require("../validators/analytics.validator");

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
const financeIdParamSchema = z.object({ recordId: objectIdSchema });
const payoutManagementQuerySchema = z.intersection(listPayoutsQuerySchema, z.object({
  search: z.string().trim().max(100).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional()
}));
const payoutDecisionBodySchema = z.strictObject({
  action: z.enum(["submit_for_approval", "approve", "reject"]),
  reason: z.string().trim().max(500).optional()
}).refine(({ action, reason }) => action !== "reject" || (reason?.length ?? 0) >= 3, {
  path: ["reason"],
  message: "Enter a rejection reason of at least 3 characters."
});
const categoryIdParamSchema = z.object({ categoryId: objectIdSchema });

router.get("/provider-booking-counts", adminUserController.getProviderBookingCounts);
router.get("/provider-category-names", adminUserController.getProviderCategoryNames);
router.get(
  "/dashboard/summary",
  validateRequest(dashboardSummaryQuerySchema, "query"),
  adminDashboardController.getDashboardSummary
);

router.get(
  "/payments",
  validateRequest(listPaymentTransactionsQuerySchema, "query"),
  adminPaymentMonitoring.listTransactions
);
router.get(
  "/payments/:transactionId",
  validateRequest(z.object({ transactionId: objectIdSchema }), "params"),
  adminPaymentMonitoring.getTransaction
);

router.get("/payouts", validateRequest(payoutManagementQuerySchema, "query"), adminProviderFinance.listPayouts);
router.get("/payouts/:recordId", validateRequest(financeIdParamSchema, "params"), adminProviderFinance.getPayout);
router.get(
  "/payouts/:recordId/earnings",
  validateRequest(financeIdParamSchema, "params"),
  validateRequest(listEarningsQuerySchema, "query"),
  adminProviderFinance.listPayoutEarnings
);
router.post(
  "/payouts/:recordId/review",
  validateRequest(financeIdParamSchema, "params"),
  validateRequest(payoutDecisionBodySchema, "body"),
  adminProviderFinance.reviewPayout
);
router.get("/earnings", validateRequest(listEarningsQuerySchema, "query"), adminProviderFinance.listEarnings);
router.get("/earnings/:recordId", validateRequest(financeIdParamSchema, "params"), adminProviderFinance.getEarning);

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

module.exports = router;
