const { z } = require("zod");

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");
const text = (max) => z.string().trim().max(max);

const createBookingSchema = z.object({
  service_id: objectId,
  provider_id: objectId,
  service_location: z.object({
    address: text(300).min(3),
    city: text(100).min(2),
    state: text(100).optional(),
    postal_code: text(20).optional(),
    notes: text(500).optional(),
  }),
  service_requirements: text(1000).optional(),
  slot: z.object({
    start: z.coerce.date(),
    end: z.coerce.date(),
  }).refine((s) => s.end > s.start, { message: "End time must be after start time", path: ["end"] }),
});

const modifyBookingSchema = z.object({
  service_location: createBookingSchema.shape.service_location.partial().optional(),
  service_requirements: text(1000).optional(),
}).refine((b) => b.service_location || b.service_requirements !== undefined, {
  message: "Nothing to modify",
});

const reasonSchema = z.object({ reason: text(500).min(3, "Reason is required") });
const idParamSchema = z.object({ id: objectId });

const page = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  search: text(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
};

const customerListQuerySchema = z.object({
  ...page,
  scope: z.enum(["active", "history"]).default("active"),
  status: z.string().optional(),
});
const providerListQuerySchema = z.object({
  ...page,
    tab: z.enum(["requests", "accepted", "history"]).default("requests"),
  status: z.string().optional(),
});
const adminListQuerySchema = z.object({ ...page, status: z.string().optional() });

module.exports = {
  createBookingSchema, modifyBookingSchema, reasonSchema, idParamSchema,
  customerListQuerySchema, providerListQuerySchema, adminListQuerySchema,
};