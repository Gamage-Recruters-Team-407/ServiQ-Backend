const express = require("express");
const { authenticate, authorizeRoles } = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");
const { earningsController } = require("../controllers/earnings.controller");
const {
  providerParamSchema,
  providerEarningParamsSchema,
  earningIdParamSchema,
  calculateEarningsBodySchema,
  summaryQuerySchema,
  listEarningsQuerySchema,
  adminListEarningsQuerySchema,
  updateEarningsStatusBodySchema,
  adjustEarningsBodySchema,
  validateEarningsRequest
} = require("../validations/earnings.validation");

function createEarningsRouters({
  controller = earningsController,
  authMiddleware = authenticate
} = {}) {
  // 1. /api/earnings
  const earningsRouter = express.Router();
  earningsRouter.use(authMiddleware);

  earningsRouter.post(
    "/calculate",
    authorizeRoles(USER_ROLES.ADMIN, USER_ROLES.PROVIDER),
    validateEarningsRequest({ body: calculateEarningsBodySchema }),
    controller.calculate
  );

  // 2. /api/providers/:providerId/earnings* (supports "me" or provider ObjectId)
  const providerEarningsRouter = express.Router();
  providerEarningsRouter.use(authMiddleware);

  providerEarningsRouter.get(
    "/:providerId/earnings/summary",
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateEarningsRequest({ params: providerParamSchema, query: summaryQuerySchema }),
    controller.getProviderSummary
  );

  providerEarningsRouter.get(
    "/:providerId/earnings/export",
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateEarningsRequest({ params: providerParamSchema, query: listEarningsQuerySchema }),
    controller.exportProviderEarningsCsv
  );

  providerEarningsRouter.get(
    "/:providerId/earnings/:earningId",
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateEarningsRequest({ params: providerEarningParamsSchema }),
    controller.getProviderEarningDetail
  );

  providerEarningsRouter.get(
    "/:providerId/earnings",
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateEarningsRequest({ params: providerParamSchema, query: listEarningsQuerySchema }),
    controller.listProviderEarnings
  );

  // 3. /api/admin/earnings*
  const adminEarningsRouter = express.Router();
  adminEarningsRouter.use(authMiddleware, authorizeRoles(USER_ROLES.ADMIN));

  adminEarningsRouter.get(
    "/",
    validateEarningsRequest({ query: adminListEarningsQuerySchema }),
    controller.listAllAdmin
  );

  adminEarningsRouter.get(
    "/:id",
    validateEarningsRequest({ params: earningIdParamSchema }),
    controller.getByIdAdmin
  );

  adminEarningsRouter.patch(
    "/:id/status",
    validateEarningsRequest({ params: earningIdParamSchema, body: updateEarningsStatusBodySchema }),
    controller.updateStatusAdmin
  );

  adminEarningsRouter.patch(
    "/:id/adjust",
    validateEarningsRequest({ params: earningIdParamSchema, body: adjustEarningsBodySchema }),
    controller.adjustAdmin
  );

  return {
    earningsRouter,
    providerEarningsRouter,
    adminEarningsRouter
  };
}

const routers = createEarningsRouters();

module.exports = {
  ...routers,
  createEarningsRouters
};
