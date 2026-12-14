
const {
  CUSTOMER_STATUSES,
  REVIEW_STATUSES,
  REVIEW_MODERATION_STATUSES,
  USER_ROLES
} = require("../constants/enums");

const {
  validateCreateReview,
  validateUpdateReview,
  validateModerateReview
} = require("../validations/reviewValidation");

const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;
const MAX_PAGE_SIZE = 50;

// =====================================
// ERROR HANDLING
// =====================================

class ReviewServiceError extends Error {
  constructor(message, status = 400, errors = undefined) {
    super(message);

    this.name = "ReviewServiceError";
    this.status = status;

    if (errors) {
      this.errors = errors;
    }
  }
}

// =====================================
// HELPER FUNCTIONS
// =====================================

function toId(value) {
  if (value == null) return null;

  const id = String(value);

  return OBJECT_ID_PATTERN.test(id)
    ? id.toLowerCase()
    : null;
}

function parsePagination({ page = 1, limit = 10 } = {}) {
  const currentPage = Number(page);
  const pageSize = Number(limit);

  if (
    !Number.isSafeInteger(currentPage) ||
    currentPage < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_PAGE_SIZE ||
    !Number.isSafeInteger((currentPage - 1) * pageSize)
  ) {
    throw new ReviewServiceError(
      "Invalid pagination parameters",
      400
    );
  }

  return {
    page: currentPage,
    limit: pageSize,
    skip: (currentPage - 1) * pageSize
  };
}

function asObject(document) {
  return typeof document?.toObject === "function"
    ? document.toObject()
    : document;
}

// =====================================
// CUSTOMER REVIEW RESPONSE
// =====================================

function ownReviewView(document) {
  const review = asObject(document);

  return {
    id: String(review._id),

    bookingId: String(review.booking_id),

    providerId: String(review.provider_id),

    serviceId: String(review.service_id),

    rating: review.rating_value,

    text: review.review_text ?? null,

    status: review.review_status,

    moderationStatus: review.moderation_status,

    submittedAt: review.submitted_at
  };
}

// =====================================
// PUBLIC REVIEW RESPONSE
//
// Customer names are not exposed
// through the public review API.
// =====================================

function publicReviewView(document) {
  const review = asObject(document);

  return {
    id: String(review._id),

    providerId: String(review.provider_id),

    serviceId: String(review.service_id),

    rating: review.rating_value,

    text: review.review_text ?? null,

    submittedAt: review.submitted_at
  };
}

// =====================================
// INPUT VALIDATION
// =====================================

function parseInput(validation) {
  if (!validation.success) {
    throw new ReviewServiceError(
      "Validation failed",
      400,

      validation.error.issues.map((issue) => ({
        field: issue.path.join(".") || "body",
        message: issue.message
      }))
    );
  }

  return validation.data;
}

// =====================================
// NAME RESOLUTION HELPERS
//
// Used by authorized provider
// and admin responses.
// =====================================

function fullName(record) {
  return [
    record?.first_name,
    record?.last_name
  ]
    .filter(
      (value) =>
        typeof value === "string" &&
        value.trim()
    )
    .map((value) => value.trim())
    .join(" ");
}

function referenceId(value) {
  return toId(value?._id ?? value);
}

// Preserve the original ObjectId when
// a referenced document is missing.

const keepReferenceId = (document, id) =>
  document ?? id;

// =====================================
// ADMIN REVIEW RESPONSE
// =====================================

function adminReviewView(document) {
  const review = asObject(document);

  const customer = review.customer_id;
  const provider = review.provider_id;
  const service = review.service_id;

  return {
    id: String(review._id),

    bookingId: String(review.booking_id),

    customerId: referenceId(customer),

    providerId: referenceId(provider),

    serviceId: referenceId(service),

    customerName:
      fullName(customer?.profile_details) ||
      fullName(customer?.user_id) ||
      null,

    providerName:
      provider?.business_information
        ?.business_name?.trim() ||
      fullName(provider?.user_id) ||
      null,

    serviceName:
      service?.name ?? null,

    rating: review.rating_value,

    text: review.review_text ?? null,

    status: review.review_status,

    moderationStatus:
      review.moderation_status,

    moderationReason:
      review.moderation_reason ?? null,

    moderatedBy:
      review.moderated_by == null
        ? null
        : String(review.moderated_by),

    moderatedAt:
      review.moderated_at ?? null,

    submittedAt:
      review.submitted_at
  };
}

// =====================================
// CREATE REVIEW SERVICE
// =====================================

function createReviewService({
  ReviewModel,
  checkReviewEligibility,
  getCustomerByUserId
} = {}) {

  if (
    !ReviewModel ||
    typeof ReviewModel.create !== "function" ||
    typeof ReviewModel.find !== "function" ||
    typeof ReviewModel.countDocuments !== "function" ||
    typeof ReviewModel.findOne !== "function" ||
    typeof ReviewModel.findById !== "function" ||
    typeof ReviewModel.findOneAndUpdate !== "function" ||
    typeof checkReviewEligibility !== "function" ||
    typeof getCustomerByUserId !== "function"
  ) {
    throw new TypeError(
      "Review model and approved lookup functions are required"
    );
  }

  // =====================================
  // CUSTOMER - SUBMIT REVIEW
  // =====================================

  async function submitReview({
    userId,
    payload
  } = {}) {

    const data = parseInput(
      validateCreateReview(payload)
    );

    const eligibility =
      await checkReviewEligibility({
        userId,
        bookingId: data.booking_id
      });

    if (
      !toId(eligibility?.bookingId) ||
      !toId(eligibility?.customerId) ||
      !toId(eligibility?.providerId) ||
      !toId(eligibility?.serviceId)
    ) {
      throw new ReviewServiceError(
        "Review eligibility data is unavailable",
        503
      );
    }

    try {
      const created = await ReviewModel.create({

        booking_id:
          eligibility.bookingId,

        customer_id:
          eligibility.customerId,

        provider_id:
          eligibility.providerId,

        service_id:
          eligibility.serviceId,

        rating_value:
          data.rating_value,

        review_text:
          data.review_text,

        review_status:
          REVIEW_STATUSES.SUBMITTED,

        moderation_status:
          REVIEW_MODERATION_STATUSES.PENDING
      });

      return ownReviewView(created);

    } catch (error) {

      if (error?.code === 11000) {
        throw new ReviewServiceError(
          "A review already exists for this booking",
          409
        );
      }

      throw error;
    }
  }

  // =====================================
  // CUSTOMER - GET MY REVIEWS
  // =====================================

  async function getMyReviews({
    userId,
    page = 1,
    limit = 10
  } = {}) {

    const authenticatedUserId =
      toId(userId);

    if (!authenticatedUserId) {
      throw new ReviewServiceError(
        "Authentication is required",
        401
      );
    }

    const customer =
      await getCustomerByUserId(
        authenticatedUserId
      );

    const customerId =
      toId(customer?._id);

    if (
      !customerId ||
      customer.account_status !==
        CUSTOMER_STATUSES.ACTIVE
    ) {
      throw new ReviewServiceError(
        "Active customer profile required",
        403
      );
    }

    const pagination = parsePagination({
      page,
      limit
    });

    const filter = {
      customer_id: customerId
    };

    const [records, total] =
      await Promise.all([

        ReviewModel.find(filter)
          .sort({
            submitted_at: -1,
            _id: -1
          })
          .skip(pagination.skip)
          .limit(pagination.limit)
          .lean(),

        ReviewModel.countDocuments(filter)

      ]);

    return {
      reviews: records.map(ownReviewView),

      total,

      page: pagination.page,

      limit: pagination.limit
    };
  }

  // =====================================
  // LIST PUBLISHED REVIEWS
  //
  // Shared query for public and
  // authenticated provider review APIs.
  //
  // Only approved and published
  // reviews are returned.
  // =====================================

  async function listPublishedReviews(
    {
      providerId,
      page = 1,
      limit = 10
    } = {},
    includeCustomerName = false
  ) {

    const requestedProviderId =
      toId(providerId);

    if (!requestedProviderId) {
      throw new ReviewServiceError(
        "Invalid provider ID",
        400
      );
    }

    const pagination = parsePagination({
      page,
      limit
    });

    const filter = {

      provider_id:
        requestedProviderId,

      review_status:
        REVIEW_STATUSES.PUBLISHED,

      moderation_status:
        REVIEW_MODERATION_STATUSES.APPROVED
    };

    // =====================================
    // BUILD REVIEW QUERY
    // =====================================

    const query = ReviewModel.find(filter)

      .select(
        "_id provider_id service_id rating_value review_text submitted_at" +
        (
          includeCustomerName
            ? " customer_id"
            : ""
        )
      )

      .sort({
        submitted_at: -1,
        _id: -1
      })

      .skip(pagination.skip)

      .limit(pagination.limit);

    // =====================================
    // RETRIEVE CUSTOMER NAME
    //
    // Only include the name when requested
    // by the authenticated provider API.
    // =====================================

    if (includeCustomerName) {

      query.populate({

        path: "customer_id",

        select:
          "profile_details.first_name profile_details.last_name user_id",

        populate: {

          path: "user_id",

          select:
            "first_name last_name"
        }

      });
    }

    // =====================================
    // EXECUTE DATABASE QUERY
    // =====================================

    const [records, total] =
      await Promise.all([

        query.lean(),

        ReviewModel.countDocuments(filter)

      ]);

    // =====================================
    // FORMAT REVIEW RESPONSE
    // =====================================

    return {

      reviews: records.map((record) => {

        const view =
          publicReviewView(record);

        // Public reviews remain anonymous.

        if (!includeCustomerName) {
          return view;
        }

        // Provider reviews include the
        // customer's first and last names.

        return {

          ...view,

          customerName:

            fullName(
              record.customer_id?.profile_details
            ) ||

            fullName(
              record.customer_id?.user_id
            ) ||

            null

        };
      }),

      total,

      page: pagination.page,

      limit: pagination.limit
    };
  }

  // =====================================
  // PUBLIC - GET PUBLISHED REVIEWS
  //
  // Customer names are not included.
  // =====================================

  async function getPublishedReviews(options) {

    return listPublishedReviews(
      options,
      false
    );
  }

  // =====================================
  // PROVIDER - GET OWN PUBLISHED REVIEWS
  //
  // Customer names are included.
  //
  // The authenticated controller obtains
  // the provider ID from the logged-in
  // user's own provider profile.
  // =====================================

  async function getProviderOwnReviews(options) {

    return listPublishedReviews(
      options,
      true
    );
  }

  // =====================================
  // CUSTOMER - GET ONE REVIEW
  // =====================================

  async function getMyReviewById({
    userId,
    reviewId
  } = {}) {

    const authenticatedUserId =
      toId(userId);

    const id =
      toId(reviewId);

    if (!authenticatedUserId) {
      throw new ReviewServiceError(
        "Authentication is required",
        401
      );
    }

    if (!id) {
      throw new ReviewServiceError(
        "Invalid review ID",
        400
      );
    }

    const customer =
      await getCustomerByUserId(
        authenticatedUserId
      );

    const customerId =
      toId(customer?._id);

    if (
      !customerId ||
      customer.account_status !==
        CUSTOMER_STATUSES.ACTIVE
    ) {
      throw new ReviewServiceError(
        "Active customer profile required",
        403
      );
    }

    const review =
      await ReviewModel.findOne({

        _id: id,

        customer_id: customerId

      }).lean();

    if (!review) {
      throw new ReviewServiceError(
        "Review not found",
        404
      );
    }

    return ownReviewView(review);
  }

  // =====================================
  // CUSTOMER - EDIT REVIEW
  //
  // Only reviews awaiting admin approval
  // can be edited by the customer.
  // =====================================

  async function updateReview({
    userId,
    reviewId,
    payload
  } = {}) {

    const authenticatedUserId =
      toId(userId);

    const id =
      toId(reviewId);

    if (!authenticatedUserId) {
      throw new ReviewServiceError(
        "Authentication is required",
        401
      );
    }

    if (!id) {
      throw new ReviewServiceError(
        "Invalid review ID",
        400
      );
    }

    const data = parseInput(
      validateUpdateReview(payload)
    );

    const customer =
      await getCustomerByUserId(
        authenticatedUserId
      );

    const customerId =
      toId(customer?._id);

    if (
      !customerId ||
      customer.account_status !==
        CUSTOMER_STATUSES.ACTIVE
    ) {
      throw new ReviewServiceError(
        "Active customer profile required",
        403
      );
    }

    // Update only the customer's own
    // pending review.

    const updated =
      await ReviewModel.findOneAndUpdate(

        {
          _id: id,

          customer_id: customerId,

          review_status: {
            $in: [

              REVIEW_STATUSES.SUBMITTED,

              REVIEW_STATUSES.PENDING_MODERATION

            ]
          },

          moderation_status:
            REVIEW_MODERATION_STATUSES.PENDING
        },

        {
          $set: {

            rating_value:
              data.rating_value,

            review_text:
              data.review_text
          }
        },

        {
          new: true,

          runValidators: true
        }

      );

    if (!updated) {

      const existing =
        await ReviewModel.findOne({

          _id: id,

          customer_id: customerId

        }).lean();

      if (!existing) {
        throw new ReviewServiceError(
          "Review not found",
          404
        );
      }

      throw new ReviewServiceError(
        "Only reviews awaiting admin approval can be edited",
        409
      );
    }

    return ownReviewView(updated);
  }

  // =====================================
  // ADMIN - GET REVIEWS
  // =====================================

  async function getAdminReviews({
    adminUserId,
    adminRole,
    status = "pending",
    page = 1,
    limit = 10
  } = {}) {

    // Check admin authentication.

    if (!toId(adminUserId)) {
      throw new ReviewServiceError(
        "Authentication is required",
        401
      );
    }

    // Check admin authorization.

    if (adminRole !== USER_ROLES.ADMIN) {
      throw new ReviewServiceError(
        "Administrator access required",
        403
      );
    }

    const normalized =
      String(status).toLowerCase();

    // Validate status filter.

    if (
      ![
        "all",
        "pending",
        "published",
        "rejected",
        "hidden"
      ].includes(normalized)
    ) {
      throw new ReviewServiceError(
        "Invalid review status filter",
        400
      );
    }

    const pagination = parsePagination({
      page,
      limit
    });

    // =====================================
    // ADMIN STATUS FILTERS
    // =====================================

    const filter = {

      // All reviews

      all: {},

      // Pending reviews

      pending: {

        review_status: {
          $in: [

            REVIEW_STATUSES.SUBMITTED,

            REVIEW_STATUSES.PENDING_MODERATION

          ]
        },

        moderation_status:
          REVIEW_MODERATION_STATUSES.PENDING
      },

      // Published reviews

      published: {

        review_status:
          REVIEW_STATUSES.PUBLISHED,

        moderation_status:
          REVIEW_MODERATION_STATUSES.APPROVED
      },

      // Rejected reviews

      rejected: {

        review_status:
          REVIEW_STATUSES.REJECTED
      },

      // Hidden reviews

      hidden: {

        review_status:
          REVIEW_STATUSES.HIDDEN
      }

    }[normalized];

    // =====================================
    // FETCH REVIEWS WITH RELATED NAMES
    // =====================================

    const [records, total] =
      await Promise.all([

        ReviewModel.find(filter)

          .sort({
            submitted_at: -1,
            _id: -1
          })

          .skip(pagination.skip)

          .limit(pagination.limit)

          // Customer name

          .populate({

            path: "customer_id",

            select:
              "profile_details.first_name profile_details.last_name user_id",

            transform:
              keepReferenceId,

            populate: {

              path: "user_id",

              select:
                "first_name last_name"
            }
          })

          // Provider name

          .populate({

            path: "provider_id",

            select:
              "business_information.business_name user_id",

            transform:
              keepReferenceId,

            populate: {

              path: "user_id",

              select:
                "first_name last_name"
            }
          })

          // Service name

          .populate({

            path: "service_id",

            select: "name",

            transform:
              keepReferenceId
          })

          .lean(),

        ReviewModel.countDocuments(filter)

      ]);

    return {

      reviews:
        records.map(adminReviewView),

      total,

      page: pagination.page,

      limit: pagination.limit
    };
  }

  // =====================================
  // ADMIN - MODERATE REVIEW
  //
  // Approve, Reject and Hide only.
  // =====================================

  async function moderateReview({
    adminUserId,
    adminRole,
    reviewId,
    action,
    reason
  } = {}) {

    const id =
      toId(reviewId);

    const adminId =
      toId(adminUserId);

    // Check authentication.

    if (!adminId) {
      throw new ReviewServiceError(
        "Authentication is required",
        401
      );
    }

    // Check authorization.

    if (adminRole !== USER_ROLES.ADMIN) {
      throw new ReviewServiceError(
        "Administrator access required",
        403
      );
    }

    // Validate review ID.

    if (!id) {
      throw new ReviewServiceError(
        "Invalid review ID",
        400
      );
    }

    // Validate moderation request.

    const data = parseInput(

      validateModerateReview({
        action,
        reason
      })

    );

    // Rejecting and hiding require a reason.

    if (
      ["reject", "hide"].includes(data.action) &&
      !data.reason
    ) {
      throw new ReviewServiceError(
        "Moderation reason is required",
        400
      );
    }

    // =====================================
    // PENDING REVIEW FILTER
    // =====================================

    const pendingStatuses = [

      REVIEW_STATUSES.SUBMITTED,

      REVIEW_STATUSES.PENDING_MODERATION

    ];

    const pendingFilter = {

      review_status: {
        $in: pendingStatuses
      },

      moderation_status:
        REVIEW_MODERATION_STATUSES.PENDING
    };

    // =====================================
    // ALLOWED MODERATION TRANSITIONS
    // =====================================

    const transitions = {

      // APPROVE PENDING REVIEW

      approve: {

        from: pendingFilter,

        toStatus:
          REVIEW_STATUSES.PUBLISHED,

        toModeration:
          REVIEW_MODERATION_STATUSES.APPROVED
      },

      // REJECT PENDING REVIEW

      reject: {

        from: pendingFilter,

        toStatus:
          REVIEW_STATUSES.REJECTED,

        toModeration:
          REVIEW_MODERATION_STATUSES.REJECTED
      },

      // HIDE PUBLISHED REVIEW

      hide: {

        from: {

          review_status:
            REVIEW_STATUSES.PUBLISHED,

          moderation_status:
            REVIEW_MODERATION_STATUSES.APPROVED
        },

        toStatus:
          REVIEW_STATUSES.HIDDEN,

        toModeration:
          REVIEW_MODERATION_STATUSES.FLAGGED
      }

    };

    const transition =
      transitions[data.action];

    // =====================================
    // UPDATE REVIEW STATUS
    // =====================================

    const updated =
      await ReviewModel.findOneAndUpdate(

        {
          _id: id,

          ...transition.from
        },

        {
          $set: {

            review_status:
              transition.toStatus,

            moderation_status:
              transition.toModeration,

            moderation_reason:
              data.reason ?? null,

            moderated_by:
              adminId,

            moderated_at:
              new Date()
          }
        },

        {
          new: true,

          runValidators: true
        }

      );

    // =====================================
    // HANDLE INVALID STATUS TRANSITIONS
    // =====================================

    if (!updated) {

      const existing =
        await ReviewModel.findById(id).lean();

      if (!existing) {
        throw new ReviewServiceError(
          "Review not found",
          404
        );
      }

      throw new ReviewServiceError(
        "Review status changed or this moderation action is not allowed",
        409
      );
    }

    return adminReviewView(updated);
  }

  // =====================================
  // RETURN SERVICE METHODS
  // =====================================

  return {

    submitReview,

    getMyReviews,

    getMyReviewById,

    updateReview,

    getPublishedReviews,

    getProviderOwnReviews,

    getAdminReviews,

    moderateReview

  };
}

// =====================================
// EXPORTS
// =====================================

module.exports = {
  ReviewServiceError,
  createReviewService
};
