const { z } = require("zod");
const {
  COMMISSION_TYPES,
  COMMISSION_RULE_STATUSES,
  COMMISSION_STATUSES
} = require("../constants/enums");

const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid id");
const dateValue = z.coerce.date();
const idParams = z.object({ id: objectId });

const ruleBody = z.object({
  rule_name: z.string().trim().min(1).max(120),
  category_id: objectId.nullable().optional(),
  commission_type: z.enum(Object.values(COMMISSION_TYPES)),
  rate_or_fixed_amount: z.number().min(0),
  effective_start: dateValue,
  effective_end: dateValue.nullable().optional(),
  rule_status: z
    .enum([COMMISSION_RULE_STATUSES.DRAFT, COMMISSION_RULE_STATUSES.ACTIVE, COMMISSION_RULE_STATUSES.INACTIVE])
    .default(COMMISSION_RULE_STATUSES.DRAFT),
  description: z.string().trim().max(500).optional()
});

const createRuleSchema = { body: ruleBody };

const updateRuleSchema = {
  params: idParams,
  body: ruleBody
    .omit({ rule_status: true })
    .partial()
    .refine((body) => Object.keys(body).length > 0, "Provide at least one field to update")
};

const ruleStatusSchema = {
  params: idParams,
  body: z.object({
    rule_status: z.enum([COMMISSION_RULE_STATUSES.ACTIVE, COMMISSION_RULE_STATUSES.INACTIVE])
  })
};

const listRulesSchema = {
  query: z.object({
    status: z.enum(Object.values(COMMISSION_RULE_STATUSES)).optional(),
    category_id: objectId.optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

const calculateSchema = { body: z.object({ payment_id: objectId }) };

const listCommissionsSchema = {
  query: z.object({
    status: z.enum(Object.values(COMMISSION_STATUSES)).optional(),
    provider_id: objectId.optional(),
    booking_id: objectId.optional(),
    payment_id: objectId.optional(),
    from: dateValue.optional(),
    to: dateValue.optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

const commissionIdSchema = { params: idParams };

const changeStatusSchema = {
  params: idParams,
  body: z.object({
    status: z.enum(Object.values(COMMISSION_STATUSES)),
    reason: z.string().trim().min(3).max(500).optional()
  })
};

const adjustSchema = {
  params: idParams,
  body: z.object({
    adjustment_amount: z
      .number()
      .refine((value) => value !== 0, "Adjustment cannot be zero"),
    reason: z.string().trim().min(3).max(500)
  })
};

module.exports = {
  createRuleSchema,
  updateRuleSchema,
  ruleStatusSchema,
  listRulesSchema,
  calculateSchema,
  listCommissionsSchema,
  commissionIdSchema,
  changeStatusSchema,
  adjustSchema
};
