
const { z } = require("zod");

// =====================================
// COMMON VALIDATION SCHEMAS
// =====================================

const mongoObjectIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "Invalid MongoDB ObjectId")
  .transform((value) => value.toLowerCase());

const ratingSchema = z
  .number()
  .int()
  .min(1)
  .max(5);

const reviewTextSchema = z
  .string()
  .trim()
  .max(500, "Review cannot exceed 500 characters")
  .nullable()
  .optional()
  .transform((value) => value || null);

// =====================================
// CUSTOMER - CREATE REVIEW
// =====================================

const createReviewSchema = z.strictObject({
  booking_id: mongoObjectIdSchema,
  rating_value: ratingSchema,
  review_text: reviewTextSchema
});

function validateCreateReview(payload) {
  return createReviewSchema.safeParse(payload);
}

// =====================================
// CUSTOMER - UPDATE REVIEW
// =====================================

const updateReviewSchema = z.strictObject({
  rating_value: ratingSchema,
  review_text: reviewTextSchema
});

function validateUpdateReview(payload) {
  return updateReviewSchema.safeParse(payload);
}

// =====================================
// ADMIN - MODERATE REVIEW
// =====================================

const moderateReviewSchema = z.strictObject({
  action: z.enum(["approve", "reject", "hide"]),

  reason: z
    .string()
    .trim()
    .max(500, "Reason cannot exceed 500 characters")
    .nullable()
    .optional()
});

function validateModerateReview(payload) {
  return moderateReviewSchema.safeParse(payload);
}

// =====================================
// EXPORTS
// =====================================

module.exports = {
  mongoObjectIdSchema,
  createReviewSchema,
  updateReviewSchema,
  moderateReviewSchema,
  validateCreateReview,
  validateUpdateReview,
  validateModerateReview
};
