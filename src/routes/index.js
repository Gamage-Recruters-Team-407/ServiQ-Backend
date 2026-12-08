
const express = require("express");

const router = express.Router();

// Existing modules
router.use("/notifications", require("./notification.routes"));

// Commission modules
router.use("/commissions", require("./commission.routes"));
router.use("/commission-rules", require("./commissionRule.routes"));

// Provider module
router.use("/providers", require("./providerRoutes"));

module.exports = router;
