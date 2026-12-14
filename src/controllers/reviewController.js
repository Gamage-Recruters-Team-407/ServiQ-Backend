
function createReviewController({
  reviewService,
  ratingService
} = {}) {
  if (!reviewService || !ratingService) {
    throw new TypeError(
      "Review and rating services are required"
    );
  }

  // =====================================
  // ERROR HANDLING
  // =====================================

  function handleError(error, res, next) {
    const knownErrors = [
      "ReviewServiceError",
      "ReviewEligibilityError",
      "ReviewRatingError"
    ];

    if (!knownErrors.includes(error?.name)) {
      return next(error);
    }

    return res.status(error.status || 400).json({
      success: false,
      message: error.message,
      ...(error.errors ? { errors: error.errors } : {})
    });
  }

  const wrap = (handler) => async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      handleError(error, res, next);
    }
  };

  // =====================================
  // CUSTOMER - SUBMIT REVIEW
  // =====================================

  const submitReview = wrap(async (req, res) => {
    const result = await reviewService.submitReview({
      userId: req.user._id,
      payload: req.body
    });

    res.status(201).json({
      success: true,
      message: "Review submitted and awaiting admin approval",
      data: result
    });
  });

  // =====================================
  // CUSTOMER - GET MY REVIEWS
  // =====================================

  const getMyReviews = wrap(async (req, res) => {
    const result = await reviewService.getMyReviews({
      userId: req.user._id,
      page: req.query.page,
      limit: req.query.limit
    });

    res.json({
      success: true,
      data: result
    });
  });

  // =====================================
  // CUSTOMER - GET ONE REVIEW
  // =====================================

  const getMyReviewById = wrap(async (req, res) => {
    const review = await reviewService.getMyReviewById({
      userId: req.user._id,
      reviewId: req.params.reviewId
    });

    res.json({
      success: true,
      data: review
    });
  });

  // =====================================
  // CUSTOMER - UPDATE REVIEW
  // =====================================

  const updateReview = wrap(async (req, res) => {
    const updated = await reviewService.updateReview({
      userId: req.user._id,
      reviewId: req.params.reviewId,
      payload: req.body
    });

    let ratingSynced = true;

    try {
      await ratingService.refreshProviderRating(
        updated.providerId
      );
    } catch (error) {
      ratingSynced = false;

      console.error(
        "Provider rating cache refresh failed:",
        error
      );
    }

    res.json({
      success: true,
      message: "Review updated and awaiting admin approval",
      data: updated,
      ratingCacheSynced: ratingSynced
    });
  });

  // =====================================
  // PUBLIC - GET PUBLISHED REVIEWS
  // =====================================

  const getPublishedReviews = wrap(async (req, res) => {
    const result = await reviewService.getPublishedReviews({
      providerId: req.params.providerId,
      page: req.query.page,
      limit: req.query.limit
    });

    res.json({
      success: true,
      data: result
    });
  });

  // =====================================
  // PUBLIC - PROVIDER RATING SUMMARY
  // =====================================

  const getProviderRatingSummary = wrap(async (req, res) => {
    const summary =
      await ratingService.getProviderRatingSummary(
        req.params.providerId
      );

    res.json({
      success: true,
      data: summary
    });
  });

  // =====================================
  // ADMIN - GET REVIEWS
  // =====================================

  const getAdminReviews = wrap(async (req, res) => {
    const result = await reviewService.getAdminReviews({
      adminUserId: req.user._id,
      adminRole: req.user.user_role,
      status: req.query.status ?? "pending",
      page: req.query.page,
      limit: req.query.limit
    });

    res.json({
      success: true,
      data: result
    });
  });

  // =====================================
  // ADMIN - APPROVE / REJECT / HIDE
  // =====================================

  const moderateReview = wrap(async (req, res) => {
    const result = await reviewService.moderateReview({
      adminUserId: req.user._id,
      adminRole: req.user.user_role,
      reviewId: req.params.reviewId,
      action: req.body?.action,
      reason: req.body?.reason
    });

    let ratingSynced = true;

    if (
      req.body.action === "approve" ||
      req.body.action === "hide"
    ) {
      try {
        await ratingService.refreshProviderRating(
          result.providerId
        );
      } catch (error) {
        ratingSynced = false;

        console.error(
          "Provider rating cache refresh failed:",
          error
        );
      }
    }

    res.json({
      success: true,
      message: "Review moderation updated",
      data: result,
      ratingCacheSynced: ratingSynced
    });
  });

  // =====================================
  // RETURN CONTROLLERS
  // =====================================

  return {
    submitReview,
    getMyReviews,
    getMyReviewById,
    updateReview,
    getPublishedReviews,
    getProviderRatingSummary,
    getAdminReviews,
    moderateReview
  };
}

module.exports = {
  createReviewController
};
