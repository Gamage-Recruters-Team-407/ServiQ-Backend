const express = require("express");
const { customerController } = require("../controllers/customerController");
const { authenticate, authorizeRoles, validateBody } = require("../middlewares/authMiddleware");
const { updateCustomerProfileSchema } = require("../validations/customerValidation");
const { uploadCustomerImage } = require("../middlewares/uploadProfileImage");
const { USER_ROLES } = require("../constants/enums");

function createCustomerRouter({
  controller = customerController,
  authMiddleware = authenticate
} = {}) {
  const router = express.Router();

  // All routes are protected and restricted to CUSTOMER role only
  router.use(authMiddleware);
  router.use(authorizeRoles(USER_ROLES.CUSTOMER));

  router.get("/", controller.getProfile);
  router.put("/", validateBody(updateCustomerProfileSchema), controller.updateProfile);
  router.delete("/", controller.deleteAccount);
  // Profile photo upload: multipart/form-data with field "photo" (JPG/PNG, max 2MB)
  router.post("/photo", uploadCustomerImage, controller.uploadPhoto);

  return router;
}

module.exports = createCustomerRouter();
module.exports.createCustomerRouter = createCustomerRouter;