const { z } = require("zod");
const {
  BOOKING_STATUSES,
  PAYMENT_STATUSES
} = require("../constants/enums");
const { objectIdSchema } = require("./admin.validator");

const PERIOD_VALUES = ["7d", "30d", "90d", "1y"];
const REPORT_TYPES = ["overview", "bookings", "financials", "operations"];

const isoDateStringSchema = z
  .string()
  .trim()
  .refine((val) => !Number.isNaN(Date.parse(val)), "Invalid date format");

const analyticsQuerySchema = z
  .object({
    period: z.enum(PERIOD_VALUES).default("30d"),
    startDate: isoDateStringSchema.optional(),
    endDate: isoDateStringSchema.optional(),
    categoryId: objectIdSchema.optional(),
    bookingStatus: z.enum(Object.values(BOOKING_STATUSES)).optional(),
    paymentStatus: z.enum(Object.values(PAYMENT_STATUSES)).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    refresh: z.enum(["true", "false"]).optional()
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return new Date(data.startDate) <= new Date(data.endDate);
      }
      return true;
    },
    { message: "startDate must be before or equal to endDate", path: ["startDate"] }
  );

const analyticsExportSchema = analyticsQuerySchema.and(
  z.object({
    reportType: z.enum(REPORT_TYPES).default("overview")
  })
);

module.exports = {
  PERIOD_VALUES,
  REPORT_TYPES,
  analyticsQuerySchema,
  analyticsExportSchema
};
