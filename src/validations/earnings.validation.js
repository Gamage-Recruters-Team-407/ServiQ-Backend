const { z } = require("zod");
const { EARNINGS_STATUSES } = require("../constants/enums");
const AppError = require("../utils/AppError");

const objectIdRegex = /^[a-fA-F0-9]{24}$/;
const objectIdSchema = z.string().regex(objectIdRegex, "Invalid identifier format");

const providerParamSchema = z.object({
  providerId: z.union([z.literal("me"), objectIdSchema])
});

const providerEarningParamsSchema = z.object({
  providerId: z.union([z.literal("me"), objectIdSchema]),
  earningId: objectIdSchema
});

const earningIdParamSchema = z.object({
  id: objectIdSchema
});

const calculateEarningsBodySchema = z.object({
  payment_id: objectIdSchema
});

const periodEnum = z.enum(["7d", "30d", "month", "year", "all", "custom"]);

const summaryQuerySchema = z.object({
  period: periodEnum.default("30d"),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional()
});

const listEarningsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(Object.values(EARNINGS_STATUSES)).optional(),
  period: periodEnum.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  sortBy: z
    .enum([
      "calculated_at",
      "created_at",
      "earnings_amount",
      "transaction_amount",
      "commission_amount",
      "earnings_status"
    ])
    .default("calculated_at"),
  sortOrder: z.enum(["asc", "desc"]).default("desc")
});

const adminListEarningsQuerySchema = listEarningsQuerySchema.extend({
  provider_id: objectIdSchema.optional()
});

const updateEarningsStatusBodySchema = z.object({
  status: z.enum(Object.values(EARNINGS_STATUSES)),
  reason: z.string().trim().min(3).max(500).optional()
});

const adjustEarningsBodySchema = z.object({
  adjustment_amount: z
    .number()
    .finite()
    .refine((value) => value !== 0, "Adjustment amount cannot be zero"),
  reason: z
    .string()
    .trim()
    .min(3, "Reason must be at least 3 characters")
    .max(500, "Reason must be at most 500 characters"),
  partial: z.boolean().optional().default(false)
});

function validateEarningsRequest(schemas) {
  return (req, res, next) => {
    req.valid = req.valid || {};

    for (const key of ["params", "query", "body"]) {
      if (!schemas[key]) continue;
      const parsed = schemas[key].safeParse(req[key] ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => ({
          field: issue.path.join(".") || key,
          message: issue.message
        }));
        return next(
          new AppError(
            issues[0]?.message || "Invalid request input",
            400,
            "VALIDATION_ERROR",
            issues
          )
        );
      }
      req.valid[key] = parsed.data;
    }

    return next();
  };
}

module.exports = {
  objectIdSchema,
  providerParamSchema,
  providerEarningParamsSchema,
  earningIdParamSchema,
  calculateEarningsBodySchema,
  summaryQuerySchema,
  listEarningsQuerySchema,
  adminListEarningsQuerySchema,
  updateEarningsStatusBodySchema,
  adjustEarningsBodySchema,
  validateEarningsRequest
};
