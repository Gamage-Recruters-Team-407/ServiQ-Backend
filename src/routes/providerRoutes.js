const express = require("express");
const { providerController } = require("../controllers/providerController");
const { serviceController } = require("../controllers/serviceController");
const { providerVerificationController } = require("../controllers/providerVerificationController");
const { providerDashboardController } = require("../controllers/providerDashboard.controller");
const { authenticate, authorizeRoles, validateBody } = require("../middlewares/authMiddleware");
const { uploadProfileImage } = require("../middlewares/uploadProfileImage");
const { uploadVerificationDocs } = require("../middlewares/uploadVerificationDocs");
const { updateProviderProfileSchema } = require("../validations/providerValidation");
const {
  providerIdParamSchema,
  listServicesQuerySchema,
  validateSource
} = require("../validations/serviceValidation");
const { USER_ROLES } = require("../constants/enums");

function createProviderRouter({
  controller = providerController,
  verificationController = providerVerificationController,
  dashboardController = providerDashboardController,
  authMiddleware = authenticate
} = {}) {
  const router = express.Router();

  router.use(authMiddleware);

  // Own profile & service offerings (Service Provider only). Keep "/me" routes BEFORE "/:id".
  router.get("/me", authorizeRoles(USER_ROLES.PROVIDER), controller.getMyProfile);
  router.get("/me/dashboard", authorizeRoles(USER_ROLES.PROVIDER), dashboardController.getDashboardSummary);
  router.put("/me", authorizeRoles(USER_ROLES.PROVIDER), validateBody(updateProviderProfileSchema), controller.updateMyProfile);
  router.post("/me/photo", authorizeRoles(USER_ROLES.PROVIDER), uploadProfileImage, controller.uploadPhoto);
  router.get("/categories", authorizeRoles(USER_ROLES.PROVIDER, USER_ROLES.ADMIN, USER_ROLES.CUSTOMER), controller.listCategories);
  router.get(
    "/me/services",
    authorizeRoles(USER_ROLES.PROVIDER),
    validateSource(listServicesQuerySchema, "query"),
    serviceController.listMyServices
  );

  // Provider's service offerings (Dev 4)
  router.get(
    "/:providerId/services",
    authorizeRoles(USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    validateSource(providerIdParamSchema, "params"),
    validateSource(listServicesQuerySchema, "query"),
    serviceController.listProviderServices
  );

  // Verification documents (Service Provider only)
  router.get("/me/verification", authorizeRoles(USER_ROLES.PROVIDER), verificationController.getMine);
  router.post("/me/verification", authorizeRoles(USER_ROLES.PROVIDER), uploadVerificationDocs, verificationController.submit);
  router.get("/me/verification/documents/:docId", authorizeRoles(USER_ROLES.PROVIDER), verificationController.myDocument);
  // Dev6: compare must be registered BEFORE "/:id" or "compare" is treated as an id
  router.get(
    "/compare",
    authorizeRoles(USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
    controller.compareProviders
  );

  // Public provider profile (customers see Active + Verified only; admin sees any)
  router.get("/:id", authorizeRoles(USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER, USER_ROLES.ADMIN), controller.getPublicProfile);

  return router;
}

module.exports = createProviderRouter();
module.exports.createProviderRouter = createProviderRouter;