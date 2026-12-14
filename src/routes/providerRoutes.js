const express = require("express");
const { providerController } = require("../controllers/providerController");
const { authenticate, authorizeRoles, validateBody } = require("../middlewares/authMiddleware");
const { uploadProfileImage } = require("../middlewares/uploadProfileImage");
const { updateProviderProfileSchema } = require("../validations/providerValidation");
const { USER_ROLES } = require("../constants/enums");

function createProviderRouter({ controller = providerController, authMiddleware = authenticate } = {}) {
  const router = express.Router();

  router.use(authMiddleware);

  // Own profile (Service Provider only). Keep "/me" routes BEFORE "/:id".
  router.get("/me", authorizeRoles(USER_ROLES.PROVIDER), controller.getMyProfile);
  router.put("/me", authorizeRoles(USER_ROLES.PROVIDER), validateBody(updateProviderProfileSchema), controller.updateMyProfile);
  router.post("/me/photo", authorizeRoles(USER_ROLES.PROVIDER), uploadProfileImage, controller.uploadPhoto);

  // Keep the comparison route before "/:id" so "compare" is not read as a provider ID.
  if (typeof controller.compareProviders === "function") {
    router.get(
      "/compare",
      authorizeRoles(USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER, USER_ROLES.ADMIN),
      controller.compareProviders
    );
  }

  // Public provider profile (customers see Active + Verified only; admin sees any)
  router.get("/:id", authorizeRoles(USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER, USER_ROLES.ADMIN), controller.getPublicProfile);

  return router;
}

module.exports = createProviderRouter();
module.exports.createProviderRouter = createProviderRouter;