
const {
  BOOKING_STATUSES,
  CUSTOMER_STATUSES,
  SERVICE_COMPLETION_STATUSES
} = require("../constants/enums");

const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;

// =====================================
// CUSTOM ERROR CLASS
// =====================================

class ReviewEligibilityError extends Error {
  constructor(message, status = 403) {
    super(message);
    this.name = "ReviewEligibilityError";
    this.status = status;
  }
}

// =====================================
// OBJECT ID HELPER
// =====================================

function toId(value) {
  if (value == null) return null;

  const raw =
    typeof value === "object" && value._id != null
      ? value._id
      : value;

  const id = String(raw);

  return OBJECT_ID_PATTERN.test(id)
    ? id.toLowerCase()
    : null;
}

// =====================================
// REVIEW ELIGIBILITY FACTORY
// =====================================

function createReviewEligibility({
  getCustomerByUserId,
  getBookingById,
  getCompletionByBookingId,
  getReviewByBookingId
} = {}) {
  const dependencies = [
    getCustomerByUserId,
    getBookingById,
    getCompletionByBookingId,
    getReviewByBookingId
  ];

  if (
    dependencies.some(
      (dependency) => typeof dependency !== "function"
    )
  ) {
    throw new TypeError(
      "All review eligibility lookup functions are required"
    );
  }

  // =====================================
  // CHECK CUSTOMER REVIEW ELIGIBILITY
  // =====================================

  return async function checkReviewEligibility({
    userId,
    bookingId
  } = {}) {
    const authenticatedUserId = toId(userId);
    const requestedBookingId = toId(bookingId);

    // 1. VALIDATE USER ID

    if (!authenticatedUserId) {
      throw new ReviewEligibilityError(
        "Authentication is required",
        401
      );
    }

    // 2. VALIDATE BOOKING ID

    if (!requestedBookingId) {
      throw new ReviewEligibilityError(
        "Invalid booking ID",
        400
      );
    }

    // 3. CHECK CUSTOMER

    const customer =
      await getCustomerByUserId(authenticatedUserId);

    const customerId = toId(customer?._id);

    if (
      !customerId ||
      customer.account_status !== CUSTOMER_STATUSES.ACTIVE
    ) {
      throw new ReviewEligibilityError(
        "Active customer profile required",
        403
      );
    }

    // 4. CHECK BOOKING OWNERSHIP

    const booking =
      await getBookingById(requestedBookingId);

    if (
      !booking ||
      toId(booking.customer_id) !== customerId
    ) {
      throw new ReviewEligibilityError(
        "Booking not found",
        404
      );
    }

    // 5. VALIDATE PROVIDER AND SERVICE

    const providerId = toId(booking.provider_id);
    const serviceId = toId(booking.service_id);

    if (!providerId || !serviceId) {
      throw new ReviewEligibilityError(
        "Booking information is unavailable",
        503
      );
    }

    // 6. CHECK BOOKING STATUS

    if (
      booking.booking_status !== BOOKING_STATUSES.COMPLETED
    ) {
      throw new ReviewEligibilityError(
        "Booking has not been completed",
        403
      );
    }

    // 7. CHECK PROVIDER SERVICE COMPLETION
    //
    // Customer confirmation is NOT required.
    // The customer becomes eligible when the
    // provider completes the service.

    const completion =
      await getCompletionByBookingId(requestedBookingId);

    if (
      !completion ||
      toId(completion.booking_id) !== requestedBookingId ||
      completion.current_status !==
        SERVICE_COMPLETION_STATUSES.COMPLETED ||
      (
        completion.customer_id != null &&
        toId(completion.customer_id) !== customerId
      ) ||
      (
        completion.provider_id != null &&
        toId(completion.provider_id) !== providerId
      )
    ) {
      throw new ReviewEligibilityError(
        "Service is not eligible for review",
        403
      );
    }

    // 8. PREVENT DUPLICATE REVIEWS

    const existingReview =
      await getReviewByBookingId(requestedBookingId);

    if (existingReview != null) {
      throw new ReviewEligibilityError(
        "A review already exists for this booking",
        409
      );
    }

    // 9. RETURN VERIFIED BOOKING DETAILS

    return {
      bookingId: requestedBookingId,
      customerId,
      providerId,
      serviceId
    };
  };
}

// =====================================
// EXPORT
// =====================================

module.exports = {
  ReviewEligibilityError,
  createReviewEligibility
};
