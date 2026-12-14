
const express = require("express");
const router = express.Router();

const scheduleController = require("../controllers/providerScheduleController");

const { authenticate, authorizeRoles } = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");

// CUSTOMER: View a provider's blocked schedules
router.get(
  "/provider/:providerId",
  scheduleController.getProviderSchedules
);

// PROVIDER: Create a schedule
router.post(
  "/me",
  authenticate,
  authorizeRoles(USER_ROLES.PROVIDER),
  scheduleController.createSchedule
);

// PROVIDER: View own schedules
router.get(
  "/me",
  authenticate,
  authorizeRoles(USER_ROLES.PROVIDER),
  scheduleController.getMySchedules
);

// PROVIDER: Update schedule
router.put(
  "/me/:scheduleId",
  authenticate,
  authorizeRoles(USER_ROLES.PROVIDER),
  scheduleController.updateSchedule
);

// PROVIDER: Delete schedule
router.delete(
  "/me/:scheduleId",
  authenticate,
  authorizeRoles(USER_ROLES.PROVIDER),
  scheduleController.deleteSchedule
);

module.exports = router;
