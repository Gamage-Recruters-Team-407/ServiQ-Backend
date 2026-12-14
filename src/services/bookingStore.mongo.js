// MONGOOSE STORE: Saves bookings and status history in MongoDB (Atlas).
// It has the same functions as bookingStore.mock.js, so bookingService can use either one.
// The mock store is still used by the tests.
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const BookingStatusHistory = require("../models/BookingStatusHistory");

// A valid MongoDB id is exactly 24 hex characters (0-9, a-f).
const isId = (value) => /^[a-f\d]{24}$/i.test(String(value ?? ""));

// MongoDB gives ids as ObjectId objects. The service compares ids with ===,
// so every ObjectId is turned into a plain string. "__v" (Mongoose version number) is removed.
function toPlain(doc) {
  if (!doc) return null;
  const out = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key === "__v") continue;
    out[key] = value instanceof mongoose.Types.ObjectId ? String(value) : value;
  }
  return out;
}

// session = null  -> normal work (no transaction)
// session = given -> every function below joins that transaction (made by runInTransaction)
function createMongoStore({ session = null } = {}) {
  return {
    session, // the adapters use this to join the same transaction (null outside a transaction)
    async create(data) {
      // booking_reference is random (made by the Booking model). In the very rare case that the
      // same reference already exists (MongoDB error 11000), try again, up to 3 times.
      for (let attempt = 1; ; attempt++) {
        try {
          const [doc] = await Booking.create([data], { session });
          return toPlain(doc.toObject());
        } catch (err) {
          const duplicateReference = err?.code === 11000 && err?.keyPattern?.booking_reference;
          if (!duplicateReference || attempt >= 3) throw err;
        }
      }
    },

    async findById(id) {
      if (!isId(id)) return null; // a wrong id is "not found" (404), not a server error (500)
      const doc = await Booking.findById(id).session(session).lean();
      return toPlain(doc);
    },

    // filter: customer_id, provider_id, service_id, statuses[], search, from, to
    async list({ filter = {}, page = 1, limit = 10 } = {}) {
      // An id filter that is not a real MongoDB id can never match, so return an empty list
      // (instead of a MongoDB error).
      for (const key of ["customer_id", "provider_id", "service_id"]) {
        if (filter[key] && !isId(filter[key])) return { items: [], total: 0 };
      }

      const query = {};
      if (filter.customer_id) query.customer_id = filter.customer_id;
      if (filter.provider_id) query.provider_id = filter.provider_id;
      if (filter.service_id) query.service_id = filter.service_id;
      if (filter.statuses && filter.statuses.length) query.booking_status = { $in: filter.statuses };

      // Date range on requested_at (used by the admin dashboard)
      if (filter.from || filter.to) {
        query.requested_at = {};
        if (filter.from) query.requested_at.$gte = new Date(filter.from);
        if (filter.to) query.requested_at.$lte = new Date(filter.to);
      }

      // Search in the same fields as the mock store. Special characters like ( * + are escaped
      // so they are searched as normal text.
      if (filter.search) {
        const escaped = String(filter.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = new RegExp(escaped, "i");
        query.$or = [
          { booking_reference: pattern },
          { "service_location.address": pattern },
          { "service_location.city": pattern },
          { service_requirements: pattern },
        ];
      }

      // Newest first (same as the mock store). _id is a second key so the order is always the same.
      const items = await Booking.find(query)
        .sort({ requested_at: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .session(session)
        .lean();
      const total = await Booking.countDocuments(query).session(session);

      return { items: items.map(toPlain), total };
    },

    // Atomic: changes the booking only if its status is still one of fromStatuses; otherwise returns null.
    // MongoDB finds and changes ONE document in one step, so two accepts at the same moment
    // cannot both win: the second one finds no "Requested" booking and gets null (409 in the service).
    async transition(id, fromStatuses, patch) {
      if (!isId(id)) return null;
      const doc = await Booking.findOneAndUpdate(
        { _id: id, booking_status: { $in: fromStatuses } },
        { $set: patch },
        { returnDocument: "after", runValidators: true, session }
      ).lean();
      return toPlain(doc);
    },

    // Used by "modify" (location and requirements only). The service checks the status first.
    async update(id, patch) {
      if (!isId(id)) return null;
      const doc = await Booking.findByIdAndUpdate(
        id,
        { $set: patch },
        { returnDocument: "after", runValidators: true, session }
      ).lean();
      return toPlain(doc);
    },

    // Append-only: the BookingStatusHistory model blocks every update and delete.
    async addHistory(entry) {
      // changed_by must be a real user id or null (null = the system made the change).
      const data = { ...entry, changed_by: isId(entry.changed_by) ? entry.changed_by : null };
      const [doc] = await BookingStatusHistory.create([data], { session });
      return toPlain(doc.toObject());
    },

    // Oldest first, so the timeline reads from top to bottom.
    async getHistory(bookingId) {
      if (!isId(bookingId)) return [];
      const rows = await BookingStatusHistory.find({ booking_id: bookingId })
        .sort({ changed_at: 1, _id: 1 })
        .session(session)
        .lean();
      return rows.map(toPlain);
    },

    // Runs work(txStore) inside one MongoDB transaction: all changes are saved together, or none.
    // Mongoose may run work() again if MongoDB asks for a retry, so work() must only do
    // database work (no notifications inside it).
    async runInTransaction(work) {
      if (session) return work(createMongoStore({ session })); // already inside a transaction
      let result;
      await mongoose.connection.transaction(async (txSession) => {
        result = await work(createMongoStore({ session: txSession }));
      });
      return result;
    },
  };
}

module.exports = { createMongoStore, toPlain, isId };