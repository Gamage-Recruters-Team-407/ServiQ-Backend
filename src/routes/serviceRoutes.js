const express = require("express");
const { serviceController } = require("../controllers/serviceController");
const {
  authenticate,
  optionalAuthenticate,
  authorizeRoles
} = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");
const {
  serviceIdParamSchema,
  providerIdParamSchema,
  createServiceSchema,
  updateServiceSchema,
  updateServiceStatusSchema,
  listServicesQuerySchema,
  validateSource
} = require("../validations/serviceValidation");

function createServiceRouter({
  controller = serviceController,
  authMiddleware = authenticate,
  optionalAuthMiddleware = optionalAuthenticate
} = {}) {
  const router = express.Router();

  // Provider's own offerings (must come before "/:id")
  router.get(
    "/mine",
    authMiddleware,
    authorizeRoles(USER_ROLES.PROVIDER),
    validateSource(listServicesQuerySchema, "query"),
    controller.listMyServices
  );

  // Provider's public offerings (optional auth)
  router.get(
    "/provider/:providerId",
    optionalAuthMiddleware,
    validateSource(providerIdParamSchema, "params"),
    validateSource(listServicesQuerySchema, "query"),
    controller.listProviderServices
  );

  // Public / authenticated catalogue & service listing
  router.get(
    "/",
    optionalAuthMiddleware,
    validateSource(listServicesQuerySchema, "query"),
    controller.listServices
  );

  router.get(
    "/:id",
    optionalAuthMiddleware,
    validateSource(serviceIdParamSchema, "params"),
    controller.getServiceById
  );

  // Provider or Administrator service CRUD & status management (SRS §9.1, §9.6–9.8, §12.2–12.3)
  router.post(
    "/",
    authMiddleware,
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateSource(createServiceSchema, "body"),
    controller.createService
  );

  router.put(
    "/:id",
    authMiddleware,
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateSource(serviceIdParamSchema, "params"),
    validateSource(updateServiceSchema, "body"),
    controller.updateService
  );

  router.patch(
    "/:id/status",
    authMiddleware,
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateSource(serviceIdParamSchema, "params"),
    validateSource(updateServiceStatusSchema, "body"),
    controller.updateServiceStatus
  );

  router.delete(
    "/:id",
    authMiddleware,
    authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateSource(serviceIdParamSchema, "params"),
    controller.deleteService
  );

  return router;
}

module.exports = createServiceRouter();
module.exports.createServiceRouter = createServiceRouter;
