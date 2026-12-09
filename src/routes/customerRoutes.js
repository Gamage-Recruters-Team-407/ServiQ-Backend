const express = require("express");
const { USER_ROLES } = require("../constants/enums");
const { customerController } = require("../controllers/customerController");
const {
  authenticate,
  authorizeRoles,
  validateBody
} = require("../middlewares/authMiddleware");
const { customerProfileUpdateSchema } = require("../validations/customerValidation");

function createCustomerRouter({
  controller = customerController,
  authMiddleware = authenticate,
  roleMiddleware = authorizeRoles(USER_ROLES.CUSTOMER)
} = {}) {
  const router = express.Router();

  router.use(authMiddleware, roleMiddleware);
  router.get("/dashboard", controller.getDashboard);
  router.get("/profile", controller.getProfile);
  router.put(
    "/profile",
    validateBody(customerProfileUpdateSchema),
    controller.updateProfile
  );

  return router;
}

module.exports = createCustomerRouter();
module.exports.createCustomerRouter = createCustomerRouter;
