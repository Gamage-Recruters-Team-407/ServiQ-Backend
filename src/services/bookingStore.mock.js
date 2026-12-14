// MOCK STORE: Bookings and status history are stored in memory (nothing is saved to MongoDB).
// This file will later be replaced with an implementation that uses Booking / BookingStatusHistory (Mongoose).
// Function names and field names will remain the same as those in the Booking model.
const crypto = require("crypto");

const newId = () => crypto.randomBytes(12).toString("hex");

function makeReference(date) {
  const prefix = date.toISOString().slice(0, 10).replace(/-/g, "");
  return `BKG-${prefix}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function createMockStore() {
  let bookings = [];
  let history = [];
  const copy = (doc) => (doc ? JSON.parse(JSON.stringify(doc)) : null);

  return {
    async create(data) {
      const now = new Date();
      const doc = {
        _id: newId(),
        booking_reference: makeReference(now),
        booking_status: "Requested",
        currency: "LKR",
        requested_at: now.toISOString(),
        rejection_reason: null,
        cancellation_reason: null,
        cancelled_by: null,
        ...data,
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
      };
      bookings.push(doc);
      return copy(doc);
    },

    async findById(id) {
      return copy(bookings.find((b) => b._id === id));
    },

    // filter: customer_id, provider_id, service_id, statuses[], search, from, to
    async list({ filter = {}, page = 1, limit = 10 } = {}) {
      const rows = bookings.filter((b) => {
        if (filter.customer_id && b.customer_id !== filter.customer_id) return false;
        if (filter.provider_id && b.provider_id !== filter.provider_id) return false;
        if (filter.service_id && b.service_id !== filter.service_id) return false;
        if (filter.statuses && filter.statuses.length && !filter.statuses.includes(b.booking_status)) return false;
        if (filter.from && new Date(b.requested_at) < new Date(filter.from)) return false;
        if (filter.to && new Date(b.requested_at) > new Date(filter.to)) return false;
        if (filter.search) {
          const q = String(filter.search).toLowerCase();
          const hay = [b.booking_reference, b.service_location?.address, b.service_location?.city, b.service_requirements]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      rows.sort((a, b) => b.requested_at.localeCompare(a.requested_at));
      const total = rows.length;
      const items = rows.slice((page - 1) * limit, page * limit).map(copy);
      return { items, total };
    },

    // Atomic: The patch is applied only if the current status is still one of the fromStatuses; otherwise, returns null.
    // (In MongoDB: findOneAndUpdate({ _id, booking_status: { $in: fromStatuses } }, patch))
    async transition(id, fromStatuses, patch) {
      const i = bookings.findIndex((b) => b._id === id && fromStatuses.includes(b.booking_status));
      if (i === -1) return null;
      bookings[i] = { ...bookings[i], ...patch, updated_at: new Date().toISOString() };
      return copy(bookings[i]);
    },

    async update(id, patch) {
      const i = bookings.findIndex((b) => b._id === id);
      if (i === -1) return null;
      bookings[i] = { ...bookings[i], ...patch, updated_at: new Date().toISOString() };
      return copy(bookings[i]);
    },

    async addHistory(entry) {
      const doc = { _id: newId(), changed_at: new Date().toISOString(), ...entry };
      history.push(doc);
      return copy(doc);
    },

        async getHistory(bookingId) {
      return history.filter((h) => h.booking_id === bookingId).map(copy);
    },

    // Same name as in the Mongo store. In memory there is no real transaction,
    // so work() simply runs with this same store.
    async runInTransaction(work) {
      return work(this);
    },

    reset() {
      bookings = [];
      history = [];
    },
  };
}

module.exports = { createMockStore, store: createMockStore() };