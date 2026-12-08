const express = require("express");
const { providerAdminController } = require("../controllers/providerAdminController");
const { authenticate, authorizeRoles, validateBody } = require("../middlewares/authMiddleware");
const { reviewVerificationSchema, changeProviderStatusSchema } = require("../validations/providerAdminValidation");
const { USER_ROLES } = require("../constants/enums");

function createProviderAdminRouter({ controller = providerAdminController, authMiddleware = authenticate } = {}) {
  const router = express.Router();

  router.use(authMiddleware);
  router.use(authorizeRoles(USER_ROLES.ADMIN));

  router.get("/", controller.list);
  router.get("/:id", controller.detail);
  router.get("/:id/documents/:docId", controller.document);
  router.patch("/:id/verification", validateBody(reviewVerificationSchema), controller.review);
  router.patch("/:id/status", validateBody(changeProviderStatusSchema), controller.changeStatus);

  return router;
}

module.exports = createProviderAdminRouter();
module.exports.createProviderAdminRouter = createProviderAdminRouter;