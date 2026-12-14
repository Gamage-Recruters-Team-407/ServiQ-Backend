
const Review = require("../models/Review");

// =====================================
// IMPORT DATABASE ADAPTERS
// =====================================

const {
  createReviewDbAdapters
} = require("../integrations/reviewDbAdapters");

// =====================================
// IMPORT REVIEW ELIGIBILITY
// =====================================

const {
  createReviewEligibility
} = require("../integrations/reviewEligibility");

// =====================================
// IMPORT SERVICES
// =====================================

const {
  createReviewService
} = require("../services/reviewService");

const {
  createReviewRatingService
} = require("../services/reviewRatingService");

// =====================================
// IMPORT CONTROLLER
// =====================================

const {
  createReviewController
} = require("../controllers/reviewController");

// =====================================
// IMPORT ROUTES
// =====================================

const {
  createReviewRoutes
} = require("./reviewRoutes");

// =====================================
// STEP 1 - DATABASE ADAPTERS
// =====================================

const adapters = createReviewDbAdapters();

// =====================================
// STEP 2 - REVIEW ELIGIBILITY
// =====================================

const checkReviewEligibility =
  createReviewEligibility(adapters);

// =====================================
// STEP 3 - REVIEW SERVICE
// =====================================

const reviewService = createReviewService({
  ReviewModel: Review,
  checkReviewEligibility,
  getCustomerByUserId: adapters.getCustomerByUserId
});

// =====================================
// STEP 4 - RATING SERVICE
// =====================================

const ratingService = createReviewRatingService({
  ReviewModel: Review
});

// =====================================
// STEP 5 - REVIEW CONTROLLER
// =====================================

const controller = createReviewController({
  reviewService,
  ratingService
});

// =====================================
// STEP 6 - EXPORT EXPRESS ROUTER
// =====================================

module.exports = createReviewRoutes(controller);
