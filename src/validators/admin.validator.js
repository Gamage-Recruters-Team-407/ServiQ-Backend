const { z } = require("zod");
const {
  USER_ROLES,
  USER_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  PAYOUT_STATUSES,
  EARNINGS_STATUSES,
  AUDIT_EVENT_TYPES,
  AUDIT_OUTCOMES
} = require("../constants/enums");
const AppError = require("../utils/AppError");
const { TRANSACTION_STATUSES } = require("../services/adminPaymentMonitoring.service");

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const objectIdSchema = z
  .string()
  .regex(objectIdRegex, "Invalid identifier format");

const dashboardSummaryQuerySchema = z.object({
  period: z.enum(["7d", "30d", "all"]).default("all")
});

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

const listPaymentTransactionsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(TRANSACTION_STATUSES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20)
}).refine(({ from, to }) => !from || !to || from <= to, {
  message: "End date must be on or after the start date",
  path: ["to"]
});

function providerFinanceQuerySchema(statuses) {
  return z.object({
    providerId: objectIdSchema.optional(),
    status: z.enum(Object.values(statuses)).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20)
  }).refine(({ from, to }) => !from || !to || from <= to, {
    message: "End date must be on or after the start date",
    path: ["to"]
  });
}

const listPayoutsQuerySchema = providerFinanceQuerySchema(PAYOUT_STATUSES);
const listEarningsQuerySchema = providerFinanceQuerySchema(EARNINGS_STATUSES);

const listAuditLogsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  event_type: z.enum(Object.values(AUDIT_EVENT_TYPES)).optional(),
  outcome: z.enum(Object.values(AUDIT_OUTCOMES)).optional(),
  classification: z.enum(["all", "significant", "routine"]).default("all"),
  correlation_reference: z.string().trim().max(100).optional(),
  resource_type: z.string().trim().max(60).optional(),
  actor_id: objectIdSchema.optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortOrder: z.enum(["asc", "desc"]).default("desc")
}).refine(({ startDate, endDate }) => !startDate || !endDate || startDate <= endDate, {
  message: "End date must be on or after the start date",
  path: ["endDate"]
});

const listServicesQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  categoryId: objectIdSchema.optional(),
  providerId: objectIdSchema.optional(),
  status: z.enum(Object.values(SERVICE_STATUSES)).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortOrder: z.enum(["asc", "desc"]).default("desc")
});

const updateServiceStatusSchema = z.object({
  status: z.enum(Object.values(SERVICE_STATUSES)),
  reason: z
    .string()
    .trim()
    .min(3, "Reason must be at least 3 characters")
    .max(500, "Reason must be at most 500 characters")
});

const listCategoriesQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(Object.values(CATEGORY_STATUSES)).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50)
});

const updateCategoryStatusSchema = z.object({
  status: z.enum(Object.values(CATEGORY_STATUSES)),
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
    // Express 5 exposes req.query through a read-only getter.
    if (source === "query") {
      req.validatedQuery = result.data;
    } else {
      req[source] = result.data;
    }
    return next();
  };
}

module.exports = {
  objectIdSchema,
  dashboardSummaryQuerySchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema,
  listPaymentTransactionsQuerySchema,
  listPayoutsQuerySchema,
  listEarningsQuerySchema,
  listAuditLogsQuerySchema,
  listServicesQuerySchema,
  updateServiceStatusSchema,
  listCategoriesQuerySchema,
  updateCategoryStatusSchema,
  validateRequest
};
