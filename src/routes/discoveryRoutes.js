const express = require("express");
const { discoveryController } = require("../controllers/discoveryController");

function createDiscoveryRouter(controller = discoveryController) {
  const router = express.Router();
  router.get("/categories", controller.listCategories);
  router.get("/services", controller.listServices);
  router.get("/services/:id", controller.getServiceById);
  router.get("/providers/discover", controller.discoverProviders);
  return router;
}

module.exports = createDiscoveryRouter();
module.exports.createDiscoveryRouter = createDiscoveryRouter;
