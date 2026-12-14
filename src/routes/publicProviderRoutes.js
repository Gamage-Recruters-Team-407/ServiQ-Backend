const express = require("express");
const { publicProviderController } = require("../controllers/publicProviderController");

function createPublicProviderRouter(controller = publicProviderController) {
  const router = express.Router();
  router.get("/", controller.getCustomerProviderList);
  return router;
}

module.exports = createPublicProviderRouter();
module.exports.createPublicProviderRouter = createPublicProviderRouter;
