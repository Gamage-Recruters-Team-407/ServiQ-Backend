const { z } = require("zod");
const { CATEGORY_STATUSES } = require("../constants/enums");
const AppError = require("../utils/AppError");

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const objectIdSchema = z
  .string()
  .trim()
  .regex(objectIdRegex, "Invalid identifier format");

const optionalNullableObjectId = z
  .union([objectIdSchema, z.literal(""), z.null()])
  .optional()
  .transform((val) => (val === "" ? null : val));

const optionalNullableString = (maxLen) =>
  z
    .union([z.string().trim().max(maxLen), z.null()])
    .optional()
    .transform((val) => (val === "" ? null : val));

const booleanQueryParam = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .optional()
  .transform((val) => val === true || val === "true" || val === "1");

const categoryIdParamSchema = z.object({
  id: objectIdSchema
});

const createCategorySchema = z.object({
  name: z
    .string({ required_error: "Category name is required" })
    .trim()
    .min(2, "Category name must be at least 2 characters")
    .max(100, "Category name must be at most 100 characters"),
  description: optionalNullableString(500),
  parent_category_id: optionalNullableObjectId,
  status: z
    .enum(Object.values(CATEGORY_STATUSES))
    .optional()
    .default(CATEGORY_STATUSES.ACTIVE),
  icon_url: optionalNullableString(500),
  image_url: optionalNullableString(500)
});

const updateCategorySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Category name must be at least 2 characters")
      .max(100, "Category name must be at most 100 characters")
      .optional(),
    description: optionalNullableString(500),
    parent_category_id: optionalNullableObjectId,
    status: z.enum(Object.values(CATEGORY_STATUSES)).optional(),
    icon_url: optionalNullableString(500),
    image_url: optionalNullableString(500)
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided for update"
  });

const updateCategoryStatusSchema = z.object({
  status: z.enum(Object.values(CATEGORY_STATUSES), {
    error: "Status must be either Active or Inactive"
  }),
  reason: z
    .string()
    .trim()
    .max(500, "Reason must be at most 500 characters")
    .optional()
});

const listCategoriesQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(Object.values(CATEGORY_STATUSES)).optional(),
  parent_category_id: z
    .union([objectIdSchema, z.literal("root"), z.literal("null"), z.literal("")])
    .optional(),
  include_inactive: booleanQueryParam,
  tree: booleanQueryParam,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  sortBy: z.enum(["name", "created_at", "updated_at", "status"]).default("name"),
  sortOrder: z.enum(["asc", "desc"]).default("asc")
});

/**
 * Express 5-safe Zod validation middleware (does not overwrite read-only req.query).
 * Parsed results are stored on req.validated[source].
 */
function validateSource(schema, source = "body") {
  return (req, res, next) => {
    const parsed = schema.safeParse(req[source] || {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || source,
        message: issue.message
      }));
      const err = new AppError(
        issues[0]?.message || "Invalid request input",
        400,
        "VALIDATION_ERROR",
        issues
      );
      err.errors = issues;
      return next(err);
    }

    req.validated = req.validated || {};
    req.validated[source] = parsed.data;
    if (source === "body") {
      req.validatedBody = parsed.data;
    }
    return next();
  };
}

module.exports = {
  objectIdSchema,
  categoryIdParamSchema,
  createCategorySchema,
  updateCategorySchema,
  updateCategoryStatusSchema,
  listCategoriesQuerySchema,
  validateSource
};
