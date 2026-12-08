const { z } = require("zod");
const { PROVIDER_ACCOUNT_STATUSES } = require("../constants/enums");

// "Pending" is the starting state, so admin cannot set it
const SETTABLE_STATUSES = Object.values(PROVIDER_ACCOUNT_STATUSES).filter((s) => s !== PROVIDER_ACCOUNT_STATUSES.PENDING);

const reviewVerificationSchema = z
  .object({
    action: z.enum(["approve", "reject"]),
    reason: z.string().trim().max(500, "Reason cannot exceed 500 characters").optional()
  })
  .superRefine((v, ctx) => {
    if (v.action === "reject" && !(v.reason && v.reason.length >= 3)) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "Enter a reason (at least 3 characters) so the provider knows what to fix." });
    }
  });

const changeProviderStatusSchema = z
  .object({
    status: z.enum(SETTABLE_STATUSES),
    reason: z.string().trim().max(500, "Reason cannot exceed 500 characters").optional()
  })
  .superRefine((v, ctx) => {
    if (v.status !== PROVIDER_ACCOUNT_STATUSES.ACTIVE && !v.reason) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "Enter a reason for this status change." });
    }
  });

module.exports = { reviewVerificationSchema, changeProviderStatusSchema };