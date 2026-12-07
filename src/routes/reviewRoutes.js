
const express = require("express");

const {
  authenticate,
  authorizeRoles
} = require("../middlewares/authMiddleware");

const { USER_ROLES } = require("../constants/enums");

function createReviewRoutes(controller) {
  const router = express.Router();

  const customer = [
    authenticate,
    authorizeRoles(USER_ROLES.CUSTOMER)
  ];

  const admin = [
    authenticate,
    authorizeRoles(USER_ROLES.ADMIN)
  ];

  // Customer APIs
  router.post(
    "/",
    ...customer,
    controller.submitReview
  );

  router.get(
    "/me",
    ...customer,
    controller.getMyReviews
  );

  // Admin APIs
  router.get(
    "/admin",
    ...admin,
    controller.getAdminReviews
  );

  router.patch(
    "/admin/:reviewId/moderate",
    ...admin,
    controller.moderateReview
  );

  // Public APIs
  router.get(
    "/providers/:providerId/summary",
    controller.getProviderRatingSummary
  );

  router.get(
    "/providers/:providerId",
    controller.getPublishedReviews
  );

  return router;
}

module.exports = {
  createReviewRoutes
};
