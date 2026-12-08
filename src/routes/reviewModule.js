
const Review = require("../models/Review");

const {
  createReviewDbAdapters
} = require("../integrations/reviewDbAdapters");

const {
  createReviewEligibility
} = require("../integrations/reviewEligibility");

const {
  createReviewService
} = require("../services/reviewService");

const {
  createReviewRatingService
} = require("../services/reviewRatingService");

const {
  createReviewController
} = require("../controllers/reviewController");

const {
  createReviewRoutes
} = require("./reviewRoutes");

const adapters = createReviewDbAdapters();

const checkReviewEligibility =
  createReviewEligibility(adapters);

const reviewService = createReviewService({
  ReviewModel: Review,
  checkReviewEligibility,
  getCustomerByUserId: adapters.getCustomerByUserId
});

const ratingService = createReviewRatingService({
  ReviewModel: Review
});

const controller = createReviewController({
  reviewService,
  ratingService
});

module.exports = createReviewRoutes(controller);
