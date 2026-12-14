
const express = require("express");

const router = express.Router();

const customerProviderController = require("../controllers/publicProviderController");

// Customer: Get available providers
router.get(
  "/",
  customerProviderController.getCustomerProviderList
);

module.exports = router;
