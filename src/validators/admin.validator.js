const { z } = require("zod");
const {
  USER_ROLES,
  USER_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../constants/enums");
const AppError = require("../utils/AppError");

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const objectIdSchema = z
  .string()
  .regex(objectIdRegex, "Invalid identifier format");

const listUsersQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  role: z.enum(Object.values(USER_ROLES)).optional(),
  status: z.enum(Object.values(USER_STATUSES)).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z
    .enum(["created_at", "first_name", "email", "account_status"])
    .default("created_at"),
  sortOrder: z.enum(["asc", "desc"]).default("desc")
});

const updateUserStatusSchema = z.object({
  status: z.enum(Object.values(USER_STATUSES)),
  reason: z
    .string()
    .trim()
    .min(3, "Reason must be at least 3 characters")
    .max(500, "Reason must be at most 500 characters")
});

const reviewProviderVerificationSchema = z.object({
  verification_status: z.enum(Object.values(PROVIDER_VERIFICATION_STATUSES)),
  account_status: z.enum(Object.values(PROVIDER_ACCOUNT_STATUSES)).optional(),
  reason: z
    .string()
    .trim()
    .min(3, "Reason must be at least 3 characters")
    .max(500, "Reason must be at most 500 characters")
});

/**
 * Express middleware that validates req[source] against a Zod schema.
 *
 * @param {import("zod").ZodTypeAny} schema
 * @param {"body"|"query"|"params"} [source]
 */
function validateRequest(schema, source = "body") {
  return (req, res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      const issues = result.error.issues.map((issue) => ({
        field: issue.path.join(".") || source,
        message: issue.message
      }));
      return next(new AppError("Validation failed", 400, "VALIDATION_ERROR", issues));
    }
    req[source] = result.data;
    return next();
  };
}

module.exports = {
  objectIdSchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema,
  validateRequest
};
