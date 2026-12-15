const { z } = require("zod");
const { SERVICE_STATUSES, PRICING_TYPES } = require("../constants/enums");
const { objectIdSchema, validateSource } = require("./categoryValidation");

const optionalNullableObjectId = z
  .union([objectIdSchema, z.literal(""), z.null()])
  .optional()
  .transform((val) => (val === "" ? null : val));

const booleanQueryParam = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .optional()
  .transform((val) => val === true || val === "true" || val === "1");

const serviceIdParamSchema = z.object({
  id: objectIdSchema
});

const providerIdParamSchema = z.object({
  providerId: objectIdSchema
});

const priceSchema = z.object({
  amount: z.coerce
    .number({ invalid_type_error: "Price amount must be a number" })
    .min(0, "Price amount must be 0 or greater")
    .max(100000000, "Price amount is too large"),
  currency: z
    .string()
    .trim()
    .min(3)
    .max(5)
    .transform((v) => v.toUpperCase())
    .optional()
    .default("LKR"),
  pricing_type: z
    .enum(Object.values(PRICING_TYPES))
    .optional()
    .default(PRICING_TYPES.FIXED)
});

const coverageSchema = z
  .object({
    coverage_area: z.string().trim().max(200).optional().default(""),
    supported_locations: z
      .array(z.string().trim().min(1).max(100))
      .max(30, "Maximum 30 supported locations allowed")
      .optional()
      .default([]),
    radius_km: z.coerce
      .number()
      .min(0, "Radius cannot be negative")
      .max(500, "Radius cannot exceed 500 km")
      .optional()
      .default(0)
  })
  .optional();

const createServiceSchema = z.object({
  name: z
    .string({ required_error: "Service name is required" })
    .trim()
    .min(2, "Service name must be at least 2 characters")
    .max(120, "Service name must be at most 120 characters"),
  description: z
    .string({ required_error: "Service description is required" })
    .trim()
    .min(10, "Service description must be at least 10 characters")
    .max(2000, "Service description must be at most 2000 characters"),
  category_id: objectIdSchema,
  provider_id: optionalNullableObjectId,
  catalog_service_id: optionalNullableObjectId,
  is_catalog_template: z.boolean().optional(),
  price: priceSchema,
  coverage: coverageSchema,
  status: z.enum(Object.values(SERVICE_STATUSES)).optional(),
  duration_minutes: z.coerce
    .number()
    .int("Duration must be a whole number of minutes")
    .min(15, "Duration must be at least 15 minutes")
    .max(1440, "Duration cannot exceed 1440 minutes")
    .optional()
    .default(60),
  images: z
    .array(z.string().trim().min(1).max(500))
    .max(10, "Maximum 10 images allowed")
    .optional()
    .default([]),
  availability_info: z.string().trim().max(500).optional().default("")
});

const updateServiceSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Service name must be at least 2 characters")
      .max(120, "Service name must be at most 120 characters")
      .optional(),
    description: z
      .string()
      .trim()
      .min(10, "Service description must be at least 10 characters")
      .max(2000, "Service description must be at most 2000 characters")
      .optional(),
    category_id: objectIdSchema.optional(),
    provider_id: optionalNullableObjectId,
    catalog_service_id: optionalNullableObjectId,
    is_catalog_template: z.boolean().optional(),
    price: priceSchema.partial().optional(),
    coverage: coverageSchema,
    status: z.enum(Object.values(SERVICE_STATUSES)).optional(),
    duration_minutes: z.coerce
      .number()
      .int("Duration must be a whole number of minutes")
      .min(15, "Duration must be at least 15 minutes")
      .max(1440, "Duration cannot exceed 1440 minutes")
      .optional(),
    images: z
      .array(z.string().trim().min(1).max(500))
      .max(10, "Maximum 10 images allowed")
      .optional(),
    availability_info: z.string().trim().max(500).optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided for update"
  });

const updateServiceStatusSchema = z.object({
  status: z.enum(Object.values(SERVICE_STATUSES), {
    error: "Invalid service status value"
  }),
  reason: z
    .string()
    .trim()
    .max(500, "Reason must be at most 500 characters")
    .optional()
});

const listServicesQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    q: z.string().trim().max(100).optional(),
    category_id: objectIdSchema.optional(),
    provider_id: objectIdSchema.optional(),
    status: z.enum(Object.values(SERVICE_STATUSES)).optional(),
    pricing_type: z.enum(Object.values(PRICING_TYPES)).optional(),
    min_price: z.coerce.number().min(0).optional(),
    max_price: z.coerce.number().min(0).optional(),
    location: z.string().trim().max(100).optional(),
    catalog_only: booleanQueryParam,
    provider_only: booleanQueryParam,
    include_inactive: booleanQueryParam,
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sortBy: z
      .enum(["created_at", "updated_at", "name", "price.amount", "status"])
      .default("created_at"),
    sortOrder: z.enum(["asc", "desc"]).default("desc")
  })
  .refine(
    (q) =>
      q.min_price === undefined ||
      q.max_price === undefined ||
      q.min_price <= q.max_price,
    { message: "min_price cannot be greater than max_price", path: ["min_price"] }
  );

module.exports = {
  serviceIdParamSchema,
  providerIdParamSchema,
  createServiceSchema,
  updateServiceSchema,
  updateServiceStatusSchema,
  listServicesQuerySchema,
  validateSource
};
