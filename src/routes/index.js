const express = require("express");

const router = express.Router();

// Each module mounts its own router here.
router.use("/notifications", require("./notification.routes"));
router.use("/providers", require("./providerRoutes"));
module.exports = router;
