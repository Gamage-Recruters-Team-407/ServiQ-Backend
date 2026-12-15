
const express = require("express");

const {
  authenticate,
  authorizeRoles
} = require("../middlewares/authMiddleware");

const { USER_ROLES } = require("../constants/enums");

function createReviewRoutes(controller) {
  const router = express.Router();

  // =====================================
  // CUSTOMER AUTHORIZATION
  // =====================================

  const customer = [
    authenticate,
    authorizeRoles(USER_ROLES.CUSTOMER)
  ];

  // =====================================
  // ADMIN AUTHORIZATION
  // =====================================

  const admin = [
    authenticate,
    authorizeRoles(USER_ROLES.ADMIN)
  ];

  // =====================================
  // CUSTOMER APIs
  // =====================================

  // Submit a new review

  router.post(
    "/",
    ...customer,
    controller.submitReview
  );

  // Get logged-in customer's reviews

  router.get(
    "/me",
    ...customer,
    controller.getMyReviews
  );

  // Update an existing review

  router.patch(
    "/:reviewId",
    ...customer,
    controller.updateReview
  );

  // =====================================
  // ADMIN APIs
  // =====================================

  // Get reviews for admin moderation

  router.get(
    "/admin",
    ...admin,
    controller.getAdminReviews
  );

  // Approve, reject or hide a review

  router.patch(
    "/admin/:reviewId/moderate",
    ...admin,
    controller.moderateReview
  );

  // =====================================
  // PROVIDER APIs
  // =====================================

  // Get logged-in provider's own
  // published reviews with customer names.

  router.get(
    "/provider/me",
    authenticate,
    authorizeRoles(USER_ROLES.PROVIDER),
    controller.getProviderOwnReviews
  );

  // =====================================
  // PUBLIC APIs
  // =====================================

  // Get provider rating summary

  router.get(
    "/providers/:providerId/summary",
    controller.getProviderRatingSummary
  );

  // Get published provider reviews.
  // Customer names remain anonymous.

  router.get(
    "/providers/:providerId",
    controller.getPublishedReviews
  );

  // =====================================
  // CUSTOMER - GET SINGLE REVIEW
  // =====================================

  // Keep parameter routes after fixed paths.

  router.get(
    "/:reviewId",
    ...customer,
    controller.getMyReviewById
  );

  return router;
}

// =====================================
// EXPORTS
// =====================================

module.exports = {
  createReviewRoutes
};
