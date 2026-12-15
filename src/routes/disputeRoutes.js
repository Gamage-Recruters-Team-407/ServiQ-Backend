
const express = require("express");

const router = express.Router();

const {
  authenticate,
  authorizeRoles
} = require("../middlewares/authMiddleware");

const upload = require("../middlewares/disputeUpload");

const {
  USER_ROLES
} = require("../constants/enums");

const disputeController = require("../controllers/disputeController");

const customerProvider = [
  USER_ROLES.CUSTOMER,
  USER_ROLES.PROVIDER
];

const adminOnly = [
  USER_ROLES.ADMIN
];

// All dispute routes require authentication.
router.use(authenticate);

// ADMIN ROUTES - declare before /:disputeId
router.get(
  "/admin/all",
  authorizeRoles(...adminOnly),
  disputeController.getAllDisputes
);

router.get(
  "/admin/statistics",
  authorizeRoles(...adminOnly),
  disputeController.getDisputeStatistics
);

router.patch(
  "/admin/:disputeId/assign",
  authorizeRoles(...adminOnly),
  disputeController.assignDisputeReviewer
);

router.patch(
  "/admin/:disputeId/status",
  authorizeRoles(...adminOnly),
  disputeController.updateDisputeStatus
);

router.post(
  "/admin/:disputeId/notes",
  authorizeRoles(...adminOnly),
  disputeController.addInvestigationNote
);

router.post(
  "/admin/:disputeId/information-request",
  authorizeRoles(...adminOnly),
  disputeController.requestAdditionalInformation
);

router.post(
  "/admin/:disputeId/investigation",
  authorizeRoles(...adminOnly),
  disputeController.recordInvestigationFindings
);

router.post(
  "/admin/:disputeId/resolve",
  authorizeRoles(...adminOnly),
  disputeController.resolveDispute
);

router.patch(
  "/admin/:disputeId/close",
  authorizeRoles(...adminOnly),
  disputeController.closeDispute
);

// CUSTOMER / PROVIDER ROUTES
router.post(
  "/",
  authorizeRoles(...customerProvider),
  disputeController.createDispute
);

router.get(
  "/my-disputes",
  authorizeRoles(...customerProvider),
  disputeController.getMyDisputes
);

router.post(
  "/:disputeId/evidence",
  authorizeRoles(...customerProvider),
  upload.array("evidence", 5),
  disputeController.addDisputeEvidence
);

router.post(
  "/:disputeId/information-response",
  authorizeRoles(...customerProvider),
  disputeController.submitInformationResponse
);

// SHARED ROUTES
router.get(
  "/:disputeId/history",
  disputeController.getDisputeHistory
);

router.get(
  "/:disputeId",
  disputeController.getDisputeById
);

module.exports = router;
