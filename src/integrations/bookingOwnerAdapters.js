// REAL ADAPTERS: How the booking module reads other modules' data and sends notifications.
// Same function names as bookingOwnerAdapters.mock.js (the mock is still used by the tests).
// Privacy rule: only the fields the booking module needs are read (.select).
// Email, phone, address and other personal data are never read here.
const Service = require("../models/Service");
const Provider = require("../models/Provider");
const Customer = require("../models/Customer");
const User = require("../models/User");
const Schedule = require("../models/Schedule");
const Booking = require("../models/Booking");
const { BOOKING_STATUSES: B, SCHEDULE_STATUSES: SCH } = require("../constants/enums");
const { getDefaultService: getNotificationService } = require("../services/notification.service");

// A valid MongoDB id is exactly 24 hex characters.
const isId = (value) => /^[a-f\d]{24}$/i.test(String(value ?? ""));
// ObjectId -> string (null stays null)
const str = (value) => (value == null ? null : String(value));

// A schedule with one of these statuses no longer holds the time slot.
const FREE_SCHEDULE_STATUSES = [SCH.CANCELLED, SCH.RESCHEDULED];
// A booking with one of these statuses no longer holds the time slot.
const FREE_BOOKING_STATUSES = [B.REJECTED, B.CANCELLED];

function createRealAdapters() {
  return {
    // ---------- Dev4: Service Catalogue (read-only) ----------
    async getService(id) {
      if (!isId(id)) return null;
      const s = await Service.findById(id).select("provider_id name status price duration_minutes").lean();
      if (!s) return null;
      return {
        id: str(s._id),
        provider_id: str(s.provider_id),
        name: s.name,
        status: s.status,
        price: {
          amount: s.price?.amount ?? 0,
          currency: s.price?.currency || "LKR",
          pricing_type: s.price?.pricing_type || null,
        },
        duration_minutes: s.duration_minutes,
      };
    },

    // ---------- Dev3: Provider Profile (read-only) ----------
    async getProvider(id) {
      if (!isId(id)) return null;
      const p = await Provider.findById(id).select("user_id account_status verification_status").lean();
      if (!p) return null;
      return {
        id: str(p._id),
        user_id: str(p.user_id),
        account_status: p.account_status,
        verification_status: p.verification_status,
      };
    },

    // ---------- Dev2: Customer (read-only) ----------
    async getCustomer(id) {
      if (!isId(id)) return null;
      const c = await Customer.findById(id).select("user_id").lean();
      return c ? { id: str(c._id), user_id: str(c.user_id) } : null;
    },

    // The logged-in user (req.user.id) -> their customer / provider profile.
    async getCustomerByUserId(userId) {
      if (!isId(userId)) return null;
      const c = await Customer.findOne({ user_id: userId }).select("_id").lean();
      return c ? { id: str(c._id) } : null;
    },

    async getProviderByUserId(userId) {
      if (!isId(userId)) return null;
      const p = await Provider.findOne({ user_id: userId }).select("_id").lean();
      return p ? { id: str(p._id) } : null;
    },

    // ---------- Task 4: names (read-only) ----------
    // Names for many bookings in ONE batch ($in), never one query per booking.
    // Returns { services: { id: name }, providers: { id: name }, customers: { id: name } }.
    // An id that is not found is simply missing from the result (the service shows null).
    // Only names are read: never email, phone or address.
    async getNames({ serviceIds = [], providerIds = [], customerIds = [] } = {}) {
      const unique = (list) => [...new Set(list.map(String))].filter(isId);
      const sIds = unique(serviceIds);
      const pIds = unique(providerIds);
      const cIds = unique(customerIds);

      const [services, providers, customers] = await Promise.all([
        sIds.length ? Service.find({ _id: { $in: sIds } }).select("name").lean() : [],
        pIds.length
          ? Provider.find({ _id: { $in: pIds } })
              .select("user_id provider_type business_information.business_name")
              .lean()
          : [],
        cIds.length ? Customer.find({ _id: { $in: cIds } }).select("user_id").lean() : [],
      ]);

      // Customer names (and individual provider names) come from the User account.
      const userIds = [...new Set([...providers, ...customers].map((x) => str(x.user_id)))].filter(isId);
      const users = userIds.length
        ? await User.find({ _id: { $in: userIds } }).select("first_name last_name").lean()
        : [];
      const userName = new Map(
        users.map((u) => [str(u._id), `${u.first_name || ""} ${u.last_name || ""}`.trim() || null])
      );

      const result = { services: {}, providers: {}, customers: {} };
      for (const s of services) result.services[str(s._id)] = s.name || null;
      for (const p of providers) {
        const business = p.business_information?.business_name?.trim() || null;
        const person = userName.get(str(p.user_id)) || null;
        // Business providers show the business name; individuals show their own name.
        result.providers[str(p._id)] = p.provider_type === "Business" ? business || person : person || business;
      }
      for (const c of customers) result.customers[str(c._id)] = userName.get(str(c.user_id)) || null;
      return result;
    },

    // ---------- Booked time (Schedule model, linked to the booking) ----------
    // The Schedule model has no provider_id, so the provider is checked through the Booking.
    // Two times clash when: old.start < new.end AND old.end > new.start.
    async checkSlot({ provider_id, start, end }) {
      const overlapping = await Schedule.find({
        scheduled_start: { $lt: end },
        scheduled_end: { $gt: start },
        schedule_status: { $nin: FREE_SCHEDULE_STATUSES },
      })
        .select("booking_id")
        .lean();
      if (overlapping.length === 0) return { available: true };

      const clash = await Booking.exists({
        _id: { $in: overlapping.map((s) => s.booking_id) },
        provider_id,
        booking_status: { $nin: FREE_BOOKING_STATUSES },
      });
      return { available: !clash };
    },

    // options.session: joins the booking's transaction when one is given.
    async createSchedule({ booking_id, start, end }, { session = null } = {}) {
      const startDate = new Date(start);
      const endDate = new Date(end);
      await Schedule.create(
        [
          {
            booking_id,
            scheduled_start: startDate,
            scheduled_end: endDate,
            duration_minutes: Math.round((endDate - startDate) / 60000),
            schedule_status: SCH.REQUESTED,
          },
        ],
        { session }
      );
    },

    // The booking's newest schedule (a schedule replaced by a reschedule is skipped).
    // A cancelled booking still shows its time.
    async getSchedule(booking_id) {
      if (!isId(booking_id)) return null;
      const s = await Schedule.findOne({ booking_id, schedule_status: { $ne: SCH.RESCHEDULED } })
        .sort({ created_at: -1, _id: -1 })
        .select("scheduled_start scheduled_end")
        .lean();
      return s ? { start: s.scheduled_start, end: s.scheduled_end } : null;
    },

    // Same as getSchedule, for many bookings in ONE query (used by the lists).
    // Returns { bookingId: { start, end } }.
    async getSchedules(bookingIds = []) {
      const ids = [...new Set(bookingIds.map(String))].filter(isId);
      if (ids.length === 0) return {};
      const rows = await Schedule.find({ booking_id: { $in: ids }, schedule_status: { $ne: SCH.RESCHEDULED } })
        .sort({ created_at: 1, _id: 1 }) // oldest first, so the newest one is written last and wins
        .select("booking_id scheduled_start scheduled_end")
        .lean();
      const result = {};
      for (const s of rows) result[str(s.booking_id)] = { start: s.scheduled_start, end: s.scheduled_end };
      return result;
    },

    // Frees the time slot when a booking is rejected or cancelled.
    // The schedule is not deleted; it is marked "Cancelled".
    async releaseSchedule(booking_id, { session = null } = {}) {
      if (!isId(booking_id)) return;
      await Schedule.updateMany(
        { booking_id, schedule_status: { $nin: [SCH.CANCELLED, SCH.COMPLETED] } },
        { $set: { schedule_status: SCH.CANCELLED } },
        { session }
      );
    },

    // ---------- Notifications (leader's notification module) ----------
    // notify() of the notification module never throws and skips an empty recipient.
    async notify(payload) {
      return getNotificationService().notify(payload);
    },
  };
}

module.exports = { createRealAdapters, adapters: createRealAdapters() };