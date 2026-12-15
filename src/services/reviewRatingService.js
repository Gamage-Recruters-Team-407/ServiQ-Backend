
const mongoose = require("mongoose");
const Review = require("../models/Review");
const Provider = require("../models/Provider");

const {
  REVIEW_STATUSES,
  REVIEW_MODERATION_STATUSES
} = require("../constants/enums");

class ReviewRatingError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ReviewRatingError";
    this.status = status;
  }
}

function checkId(id) {
  if (
    typeof id !== "string" ||
    !/^[0-9a-fA-F]{24}$/.test(id)
  ) {
    throw new ReviewRatingError("Invalid provider ID");
  }

  return id.toLowerCase();
}

function createReviewRatingService({
  ReviewModel = Review,
  ProviderModel = Provider
} = {}) {
  // =====================================
  // GET PROVIDER RATING SUMMARY
  // =====================================

  async function getProviderRatingSummary(providerId) {
    const id = checkId(providerId);

    const [result] = await ReviewModel.aggregate([
      {
        $match: {
          provider_id: new mongoose.Types.ObjectId(id),
          review_status: REVIEW_STATUSES.PUBLISHED,
          moderation_status:
            REVIEW_MODERATION_STATUSES.APPROVED
        }
      },
      {
        $group: {
          _id: "$provider_id",
          averageRating: { $avg: "$rating_value" },
          reviewCount: { $sum: 1 }
        }
      }
    ]);

    return {
      providerId: id,
      averageRating: result?.averageRating ?? 0,
      reviewCount: result?.reviewCount ?? 0
    };
  }

  // =====================================
  // REFRESH PROVIDER RATING
  // =====================================

  async function refreshProviderRating(providerId) {
    const summary = await getProviderRatingSummary(
      String(providerId)
    );

    const update = await ProviderModel.updateOne(
      {
        _id: summary.providerId
      },
      {
        $set: {
          rating_average:
            Math.round(summary.averageRating * 100) / 100,
          rating_count: summary.reviewCount
        }
      }
    );

    if (!update.matchedCount) {
      throw new ReviewRatingError(
        "Provider profile not found",
        404
      );
    }

    return summary;
  }

  return {
    getProviderRatingSummary,
    refreshProviderRating
  };
}

module.exports = {
  ReviewRatingError,
  createReviewRatingService
};
