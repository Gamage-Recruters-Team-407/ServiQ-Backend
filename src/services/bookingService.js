// Main business logic of the Booking module. Since the database and adapters are injected, it is easy to switch from mock implementations to real ones.
const AppError = require("../utils/AppError");
const { BOOKING_STATUSES: S, NOTIFICATION_EVENT_TYPES: N } = require("../constants/enums");
const {
  canTransition,
  canActorTransition,
  requiresReason,
  getAllowedNextStatuses,
} = require("../constants/bookingTransitions");

// ✱ PROVISIONAL: Disputed is included in the "active" list because it requires attention. This needs to be confirmed.
const ACTIVE_STATUSES = [S.REQUESTED, S.ACCEPTED, S.CONFIRMED, S.IN_PROGRESS, S.DISPUTED];
const HISTORY_STATUSES = [S.COMPLETED, S.CANCELLED, S.REJECTED];
const PROVIDER_TABS = {
  requests: [S.REQUESTED],
  // ✱ PROVISIONAL: Disputed is shown here so the provider can still see it.
  accepted: [S.ACCEPTED, S.CONFIRMED, S.IN_PROGRESS, S.DISPUTED],
  history: HISTORY_STATUSES,
};
// ✱ Statuses that can be modified (only non-scheduling details, such as location and requirements)
const MODIFIABLE_STATUSES = [S.REQUESTED, S.ACCEPTED];
const LOCATION_KEYS = ["address", "city", "state", "postal_code", "notes"];

const fail = (status, code, message, details = null) => new AppError(message, status, code, details);

function createBookingService({ store, adapters, now = () => Date.now() }) {
  // ---------- helpers ----------
  async function loadBooking(id) {
    const booking = id ? await store.findById(String(id)) : null;
    if (!booking) throw fail(404, "BOOKING_NOT_FOUND", "Booking not found");
    return booking;
  }

  function assertParticipant(actor, booking) {
    if (actor.type === "admin" || actor.type === "system") return;
    if (actor.type === "customer" && actor.customerId && booking.customer_id === actor.customerId) return;
    if (actor.type === "provider" && actor.providerId && booking.provider_id === actor.providerId) return;
    throw fail(404, "BOOKING_NOT_FOUND", "Booking not found");
  }

    // Whitelist: only these booking fields are sent to the frontend and to other modules.
  // Internal fields (cancelled_by, __v, created_at, map coordinates) are never sent.
  const VIEW_FIELDS = [
    "booking_reference",
    "booking_status",
    "customer_id",
    "provider_id",
    "service_id",
    "service_requirements",
    "total_amount",
    "currency",
    "requested_at",
    "updated_at", // the reviews pages show it as the date of a completed booking
    "rejection_reason",
    "cancellation_reason",
  ];

  function toView(booking, actor) {
    const view = { id: booking._id, _id: booking._id };
    for (const key of VIEW_FIELDS) view[key] = booking[key] ?? null;
    const location = booking.service_location || {};
    view.service_location = {};
    for (const key of LOCATION_KEYS) if (location[key] != null) view.service_location[key] = location[key];
    view.allowed_actions = actor ? getAllowedNextStatuses(booking.booking_status, actor.type) : [];
    view.can_modify = actor?.type === "customer" && MODIFIABLE_STATUSES.includes(booking.booking_status);
    return view;
  }

  // Status history without the user id of the person who made the change.
  const toHistoryView = (h) => ({
    from_status: h.from_status ?? null,
    to_status: h.to_status,
    changed_by_role: h.changed_by_role,
    reason: h.reason ?? null,
    changed_at: h.changed_at,
  });

  // Every booking response is built here: whitelist + names (Task 4) + schedule.
  // Names and schedules for many bookings are loaded in ONE batch each (never one query per booking).
  // If the name lookup fails, the names are null and the request still works.
  async function present(bookings, actor) {
    const ids = (key) => bookings.map((b) => b[key]);
    let names = { services: {}, providers: {}, customers: {} };
    try {
      names = await adapters.getNames({
        serviceIds: ids("service_id"),
        providerIds: ids("provider_id"),
        customerIds: ids("customer_id"),
      });
    } catch (err) {
      console.error("[booking] name lookup failed:", err.message);
    }
    const schedules = await adapters.getSchedules(bookings.map((b) => b._id));
    return bookings.map((b) => ({
      ...toView(b, actor),
      service: { id: b.service_id, name: names.services?.[b.service_id] ?? null },
      provider: { id: b.provider_id, name: names.providers?.[b.provider_id] ?? null },
      customer: { id: b.customer_id, name: names.customers?.[b.customer_id] ?? null },
      schedule: schedules[b._id] ?? null,
    }));
  }

  const presentOne = async (booking, actor) => (await present([booking], actor))[0];

  // The booking action must not fail even if the notification fails.
  async function notifySafe(payloadOrFactory) {
    try {
      const payload = typeof payloadOrFactory === "function" ? await payloadOrFactory() : payloadOrFactory;
      if (!payload?.recipientId) return;
      await adapters.notify(payload);
    } catch (err) {
      console.error("[booking] notification failed:", err.message);
    }
  }

  async function userIdOfProvider(providerId) {
    return (await adapters.getProvider(providerId))?.user_id || null;
  }
  async function userIdOfCustomer(customerId) {
    return (await adapters.getCustomer(customerId))?.user_id || null;
  }

  // ---------- Create ----------
  async function createBooking(actor, input) {
    if (actor.type !== "customer" || !actor.customerId) {
      throw fail(403, "FORBIDDEN", "Only customers can request a booking");
    }
    const start = new Date(input?.slot?.start);
    const end = new Date(input?.slot?.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      throw fail(400, "INVALID_SLOT", "Please choose a valid date and time");
    }
    if (start.getTime() <= now()) {
      throw fail(400, "INVALID_SLOT", "The booking time must be in the future");
    }

    const service = await adapters.getService(input.service_id);
    if (!service) throw fail(404, "SERVICE_NOT_FOUND", "Service not found");
    if (service.status !== "Active") throw fail(409, "SERVICE_UNAVAILABLE", "This service is not available right now");
    if (String(input.provider_id) !== String(service.provider_id)) {
      throw fail(400, "PROVIDER_SERVICE_MISMATCH", "This provider does not offer the selected service");
    }
    const provider = await adapters.getProvider(service.provider_id);
    // The provider must be Active AND Verified by an admin to receive bookings.
    if (!provider || provider.account_status !== "Active" || provider.verification_status !== "Verified") {
      throw fail(409, "PROVIDER_UNAVAILABLE", "This provider is not available right now");
    }

    const slot = await adapters.checkSlot({ provider_id: provider.id, start, end });
    if (!slot.available) throw fail(409, "SLOT_UNAVAILABLE", "This time is no longer available");

        // The booking, its time slot and the first history record are saved together in ONE transaction:
    // all of them, or none (no booking without a time or a history record).
    // Notifications are sent after the transaction (below), never inside it.
    const booking = await store.runInTransaction(async (tx) => {
      // The price is calculated on the server using the service price. Client-provided amounts are not trusted.
      const created = await tx.create({
        customer_id: actor.customerId,
        provider_id: provider.id,
        service_id: service.id,
        service_location: input.service_location || {},
        service_requirements: input.service_requirements || null,
        total_amount: service.price.amount,
        currency: service.price.currency || "LKR",
      });
      await adapters.createSchedule(
        { booking_id: created._id, provider_id: provider.id, start, end },
        { session: tx.session }
      );
      await tx.addHistory({
        booking_id: created._id,
        from_status: null,
        to_status: S.REQUESTED,
        changed_by: actor.userId || null,
        changed_by_role: actor.type,
        reason: null,
        note: null,
      });
      return created;
    });
    await notifySafe({
      recipientId: provider.user_id,
      eventType: N.BOOKING_REQUEST,
      relatedRecordId: booking._id,
      title: "New booking request",
      message: `You have a new booking request for ${service.name}.`,
    });
    await notifySafe({
      recipientId: actor.userId,
      eventType: N.BOOKING_REQUEST,
      relatedRecordId: booking._id,
      title: "Booking request sent",
      message: `Your booking request for ${service.name} was sent to the provider.`,
    });
    return presentOne(booking, actor);
  }

  // ---------- Read ----------
  async function getBooking(actor, id) {
    const booking = await loadBooking(id);
    assertParticipant(actor, booking);
    const [view, history] = await Promise.all([presentOne(booking, actor), store.getHistory(booking._id)]);
    return { ...view, status_history: history.map(toHistoryView) };
  }

  async function listBookings(actor, query = {}) {
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 50);
    const filter = { search: query.search || null, from: query.from || null, to: query.to || null };

    if (actor.type === "customer") filter.customer_id = actor.customerId;
    else if (actor.type === "provider") filter.provider_id = actor.providerId;
    else if (actor.type !== "admin" && actor.type !== "system") throw fail(403, "FORBIDDEN", "Access denied");

    let allowed = null; // null = all statuses
    if (actor.type === "customer" && query.scope) {
      if (query.scope === "active") allowed = ACTIVE_STATUSES;
      else if (query.scope === "history") allowed = HISTORY_STATUSES;
      else throw fail(400, "VALIDATION_ERROR", "scope must be 'active' or 'history'");
    }
    if (actor.type === "provider" && query.tab) {
        if (!PROVIDER_TABS[query.tab]) throw fail(400, "VALIDATION_ERROR", "tab must be 'requests', 'accepted' or 'history'");
      allowed = PROVIDER_TABS[query.tab];
    }
    let statuses = allowed;
    if (query.status) {
      if (!Object.values(S).includes(query.status)) throw fail(400, "VALIDATION_ERROR", "Unknown status");
      statuses = allowed ? allowed.filter((x) => x === query.status) : [query.status];
    }
    if (statuses && statuses.length === 0) {
      return { items: [], pagination: { page, limit, total: 0, total_pages: 1 } };
    }
    filter.statuses = statuses;

    const { items, total } = await store.list({ filter, page, limit });
    const views = await present(items, actor);
    return { items: views, pagination: { page, limit, total, total_pages: Math.max(Math.ceil(total / limit), 1) } };
  }

  // ---------- Status changes (This is the function also called by other modules such as Payment, Completion, and Dispute) ----------
  async function transitionStatus(actor, id, toStatus, meta = {}) {
    const booking = await loadBooking(id);
    assertParticipant(actor, booking);
    const from = booking.booking_status;

    if (!canTransition(from, toStatus)) {
      throw fail(409, "INVALID_STATUS_TRANSITION", `Cannot change status from "${from}" to "${toStatus}"`);
    }
    if (!canActorTransition(toStatus, actor.type)) {
      throw fail(403, "FORBIDDEN", "You are not allowed to make this change");
    }
    const reason = String(meta.reason || "").trim();
    if (requiresReason(toStatus) && reason.length < 3) {
      throw fail(400, "REASON_REQUIRED", "A reason is required (at least 3 characters)");
    }

    const patch = { booking_status: toStatus };
    if (toStatus === S.REJECTED) patch.rejection_reason = reason;
    if (toStatus === S.CANCELLED) {
      patch.cancellation_reason = reason;
      patch.cancelled_by = actor.userId || null;
    }

    // The status change, its history record and freeing the time slot are saved together
    // in ONE transaction: all of them, or none.
    const updated = await store.runInTransaction(async (tx) => {
      // Prevent simultaneous conflicting updates: the status changes only if it is still `from`.
      const changed = await tx.transition(booking._id, [from], patch);
      if (!changed) return null; // someone else changed this booking first
      await tx.addHistory({
        booking_id: booking._id,
        from_status: from,
        to_status: toStatus,
        changed_by: actor.userId || null,
        changed_by_role: actor.type,
        reason: reason || null,
        note: meta.note || null,
      });
      if (toStatus === S.REJECTED || toStatus === S.CANCELLED) {
        await adapters.releaseSchedule(booking._id, { session: tx.session });
      }
      return changed;
    });
    if (!updated) {
      throw fail(409, "BOOKING_STATUS_CHANGED", "This booking was just updated by someone else. Please refresh.");
    }

    if (toStatus === S.ACCEPTED || toStatus === S.REJECTED) {
      await notifySafe(async () => ({
        recipientId: await userIdOfCustomer(booking.customer_id),
        eventType: N.BOOKING_ACCEPTANCE_OR_REJECTION,
        relatedRecordId: booking._id,
        title: toStatus === S.ACCEPTED ? "Booking accepted" : "Booking rejected",
        message: toStatus === S.ACCEPTED ? "Your booking request was accepted." : "Your booking request was rejected.",
      }));
    } else if (toStatus === S.CONFIRMED) {
      await notifySafe(async () => ({
        recipientId: await userIdOfCustomer(booking.customer_id),
        eventType: N.SCHEDULE_OR_SERVICE_UPDATE,
        relatedRecordId: booking._id,
        title: "Booking confirmed",
        message: "Your booking has been confirmed.",
      }));
    } else if (toStatus === S.CANCELLED && actor.type === "customer") {
      await notifySafe(async () => ({
        recipientId: await userIdOfProvider(booking.provider_id),
        eventType: N.SCHEDULE_OR_SERVICE_UPDATE,
        relatedRecordId: booking._id,
        title: "Booking cancelled",
        message: "The customer cancelled the booking.",
      }));
    } else if (toStatus === S.CANCELLED && actor.type === "admin") {
      await notifySafe(async () => ({
        recipientId: await userIdOfCustomer(booking.customer_id),
        eventType: N.SCHEDULE_OR_SERVICE_UPDATE,
        relatedRecordId: booking._id,
        title: "Booking cancelled",
        message: "Your booking was cancelled by ServiQ.",
      }));
      await notifySafe(async () => ({
        recipientId: await userIdOfProvider(booking.provider_id),
        eventType: N.SCHEDULE_OR_SERVICE_UPDATE,
        relatedRecordId: booking._id,
        title: "Booking cancelled",
        message: "A booking assigned to you was cancelled by ServiQ.",
      }));
    }
    return presentOne(updated, actor);
  }

  const acceptBooking = (actor, id) => transitionStatus(actor, id, S.ACCEPTED);
  const rejectBooking = (actor, id, { reason } = {}) => transitionStatus(actor, id, S.REJECTED, { reason });
  const cancelBooking = (actor, id, { reason } = {}) => transitionStatus(actor, id, S.CANCELLED, { reason });

  // ---------- Modify (Only non-scheduling details can be changed; date/time changes are handled by Dev8's Reschedule feature) ----------
  async function modifyBooking(actor, id, input = {}) {
    const booking = await loadBooking(id);
    if (actor.type !== "customer") throw fail(403, "FORBIDDEN", "Only the customer can modify a booking");
    assertParticipant(actor, booking);
    if (input.slot || input.scheduled_start || input.scheduled_end) {
      throw fail(400, "USE_RESCHEDULE", "To change the date or time, please use Reschedule");
    }
    if (!MODIFIABLE_STATUSES.includes(booking.booking_status)) {
      throw fail(409, "NOT_MODIFIABLE", `A booking that is "${booking.booking_status}" cannot be modified`);
    }

    const patch = {};
    if (input.service_location && typeof input.service_location === "object") {
      const next = { ...(booking.service_location || {}) };
      for (const key of LOCATION_KEYS) if (key in input.service_location) next[key] = input.service_location[key];
      patch.service_location = next;
    }
    if ("service_requirements" in input) patch.service_requirements = input.service_requirements;
    if (Object.keys(patch).length === 0) throw fail(400, "VALIDATION_ERROR", "Nothing to change");

    const updated = await store.update(booking._id, patch);
    await notifySafe({
      recipientId: await userIdOfProvider(booking.provider_id),
      eventType: N.SCHEDULE_OR_SERVICE_UPDATE,
      relatedRecordId: booking._id,
      title: "Booking updated",
      message: "The customer updated the booking details.",
    });
    return presentOne(updated, actor);
  }

  // For other modules (Messaging, Reviews, etc.)
  async function getParticipants(id) {
    const b = await loadBooking(id);
    return { customer_id: b.customer_id, provider_id: b.provider_id, booking_status: b.booking_status };
  }

  return {
    createBooking,
    getBooking,
    listBookings,
    transitionStatus,
    acceptBooking,
    rejectBooking,
    cancelBooking,
    modifyBooking,
    getParticipants,
    ACTIVE_STATUSES,
    HISTORY_STATUSES,
  };
}

// The app uses the real MongoDB store and the real adapters.
// The tests build their own service with the mock store and mock adapters.
const { createMongoStore } = require("./bookingStore.mongo");
const { adapters } = require("../integrations/bookingOwnerAdapters");
const defaultService = createBookingService({ store: createMongoStore(), adapters });

module.exports = { createBookingService, ...defaultService };