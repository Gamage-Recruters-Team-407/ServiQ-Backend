const express = require("express");
const router = express.Router();

const { authenticate, authorizeRoles } = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");

const {
  createAvailability,
  getMyAvailability,
  updateAvailability,
  deleteAvailability,
  getPublicAvailability,
  getProviderAvailability,
} = require("../controllers/provavailabilityController");

// Public: any user can view provider availability
router.get("/", getPublicAvailability);
router.get("/provider/:providerId", getProviderAvailability);

// Provider only: manage own availability
router.get("/me", authenticate, authorizeRoles(USER_ROLES.PROVIDER), getMyAvailability);
router.post("/me", authenticate, authorizeRoles(USER_ROLES.PROVIDER), createAvailability);
router.put("/me/:id", authenticate, authorizeRoles(USER_ROLES.PROVIDER), updateAvailability);
router.delete("/me/:id", authenticate, authorizeRoles(USER_ROLES.PROVIDER), deleteAvailability);

module.exports = router;