const AppError = require("../utils/AppError");
const { ok, created } = require("../utils/response");
const bookingService = require("../services/bookingService");
const { adapters } = require("../integrations/bookingOwnerAdapters.mock");
const v = require("../validations/bookingValidation");

// zod result -> AppError (400)
function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const details = r.error.issues.map((i) => ({ field: i.path.join("."), message: i.message }));
    throw new AppError("Validation failed", 400, "VALIDATION_ERROR", details);
  }
  return r.data;
}

// A booking id that is not a valid MongoDB id can never exist, so it is "not found" (404).
// This is the same answer as for a booking that does not exist or belongs to someone else.
function bookingIdFrom(req) {
  const r = v.idParamSchema.safeParse(req.params ?? {});
  if (!r.success) throw new AppError("Booking not found", 404, "BOOKING_NOT_FOUND");
  return r.data.id;
}

const idOf = (p) => (p ? String(p.id || p._id) : null);

// req.user (from JWT) -> actor used by the service layer
async function actorFrom(req) {
  const { id, role } = req.user || {};
  if (role === "Customer") {
    const profile = await adapters.getCustomerByUserId(id);
    if (!profile) throw new AppError("Customer profile not found", 403, "FORBIDDEN");
    return { type: "customer", userId: id, customerId: idOf(profile) };
  }
  if (role === "Service Provider") {
    const profile = await adapters.getProviderByUserId(id);
    if (!profile) throw new AppError("Provider profile not found", 403, "FORBIDDEN");
    return { type: "provider", userId: id, providerId: idOf(profile) };
  }
  if (role === "Administrator") return { type: "admin", userId: id };
  throw new AppError("Access denied", 403, "FORBIDDEN");
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

const listOf = (res, result) => ok(res, result.items, { pagination: result.pagination });

exports.createBooking = wrap(async (req, res) => {
  const input = parse(v.createBookingSchema, req.body);
  const actor = await actorFrom(req);
  created(res, await bookingService.createBooking(actor, input));
});

exports.listMyBookings = wrap(async (req, res) => {
  const query = parse(v.customerListQuerySchema, req.query);
  listOf(res, await bookingService.listBookings(await actorFrom(req), query));
});

exports.getBooking = wrap(async (req, res) => {
  const id = bookingIdFrom(req);
  ok(res, await bookingService.getBooking(await actorFrom(req), id));
});

exports.modifyBooking = wrap(async (req, res) => {
  const id = bookingIdFrom(req);
  const body = req.body || {};
  // date/time changes are not allowed here (Reschedule module) - let the service say so
  if (body.slot || body.scheduled_start || body.scheduled_end) {
    return ok(res, await bookingService.modifyBooking(await actorFrom(req), id, { slot: true }));
  }
  const input = parse(v.modifyBookingSchema, body);
  ok(res, await bookingService.modifyBooking(await actorFrom(req), id, input));
});

exports.cancelBooking = wrap(async (req, res) => {
  const id = bookingIdFrom(req);
  const { reason } = parse(v.reasonSchema, req.body);
  ok(res, await bookingService.transitionStatus(await actorFrom(req), id, "Cancelled", { reason }));
});

exports.listProviderBookings = wrap(async (req, res) => {
  const query = parse(v.providerListQuerySchema, req.query);
  listOf(res, await bookingService.listBookings(await actorFrom(req), query));
});

exports.acceptBooking = wrap(async (req, res) => {
  const id = bookingIdFrom(req);
  ok(res, await bookingService.transitionStatus(await actorFrom(req), id, "Accepted", {}));
});

exports.rejectBooking = wrap(async (req, res) => {
  const id = bookingIdFrom(req);
  const { reason } = parse(v.reasonSchema, req.body);
  ok(res, await bookingService.transitionStatus(await actorFrom(req), id, "Rejected", { reason }));
});

exports.listAdminBookings = wrap(async (req, res) => {
  const query = parse(v.adminListQuerySchema, req.query);
  listOf(res, await bookingService.listBookings(await actorFrom(req), query));
});

exports.getAdminBooking = exports.getBooking;