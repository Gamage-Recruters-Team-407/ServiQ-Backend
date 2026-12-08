const express = require("express");
const { providerController } = require("../controllers/providerController");
const { serviceController } = require("../controllers/serviceController");
const { providerVerificationController } = require("../controllers/providerVerificationController");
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
  authMiddleware = authenticate
} = {}) {
  const router = express.Router();

  router.use(authMiddleware);

  // Own profile & service offerings (Service Provider only). Keep "/me" routes BEFORE "/:id".
  router.get("/me", authorizeRoles(USER_ROLES.PROVIDER), controller.getMyProfile);
  router.put("/me", authorizeRoles(USER_ROLES.PROVIDER), validateBody(updateProviderProfileSchema), controller.updateMyProfile);
  router.post("/me/photo", authorizeRoles(USER_ROLES.PROVIDER), uploadProfileImage, controller.uploadPhoto);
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

  // Public provider profile (customers see Active + Verified only; admin sees any)
  router.get("/:id", authorizeRoles(USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER, USER_ROLES.ADMIN), controller.getPublicProfile);

  return router;
}

module.exports = createProviderRouter();
module.exports.createProviderRouter = createProviderRouter;