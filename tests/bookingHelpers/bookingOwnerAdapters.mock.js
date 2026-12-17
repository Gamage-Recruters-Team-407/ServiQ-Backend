// MOCK ADAPTERS: Fake Service, Provider, Customer, Schedule and Notification data kept in memory.
// Do not delete: the booking unit tests use this file. Without it the tests fail.
// The real server uses bookingOwnerAdapters.js. Both files have the same function names.
const MOCK_CUSTOMER_ID = "665f00000000000000000101";
const MOCK_PROVIDER_ID = "665f00000000000000000201";
const MOCK_PROVIDER2_ID = "665f00000000000000000202";
const MOCK_SERVICE_ID = "665f00000000000000000301";
const MOCK_INACTIVE_SERVICE_ID = "665f00000000000000000302";
const MOCK_SERVICE_OF_PROVIDER2_ID = "665f00000000000000000303";

function createMockAdapters() {
  const services = [
    { id: MOCK_SERVICE_ID, provider_id: MOCK_PROVIDER_ID, name: "Deep Home Cleaning", status: "Active", price: { amount: 4500, currency: "LKR" }, duration_minutes: 120 },
    { id: MOCK_INACTIVE_SERVICE_ID, provider_id: MOCK_PROVIDER_ID, name: "Sofa Cleaning", status: "Inactive", price: { amount: 3000, currency: "LKR" }, duration_minutes: 60 },
    { id: MOCK_SERVICE_OF_PROVIDER2_ID, provider_id: MOCK_PROVIDER2_ID, name: "Pipe Leak Repair", status: "Active", price: { amount: 2500, currency: "LKR" }, duration_minutes: 90 },
  ];
  const providers = [
    { id: MOCK_PROVIDER_ID, user_id: "mock-provider-user", account_status: "Active", verification_status: "Verified", name: "Sunil Perera" },
    { id: MOCK_PROVIDER2_ID, user_id: "mock-provider2-user", account_status: "Suspended", verification_status: "Verified", name: "Quick Fix Plumbing" },
  ];
  const reservations = []; // { booking_id, provider_id, start, end }
  const notifications = []; // Used for testing
  // Task 4 names. Only the first customer has a name, so the tests can check that a missing name gives null.
  const customerNames = { [MOCK_CUSTOMER_ID]: "Nimal Fernando" };

  return {
    async getService(id) {
      return services.find((s) => s.id === id) || null; // TODO: Dev4 (Service Catalogue) interface
    },
    async getProvider(id) {
      return providers.find((p) => p.id === id) || null; // TODO: Dev3 (Provider Profile) interface
    },
    async getCustomer(id) {
      return { id, user_id: "mock-customer-user" }; // TODO: Dev2 (Customer) interface
    },
    // Returns the profile associated with the logged-in user. Currently, all customer/provider users share the same mock profile.
    async getCustomerByUserId() {
      return { id: MOCK_CUSTOMER_ID };
    },
    async getProviderByUserId() {
      return { id: MOCK_PROVIDER_ID };
    },
    // TODO: Dev8 (Availability and Scheduling) interface
    async checkSlot({ provider_id, start, end }) {
      const clash = reservations.some((r) => r.provider_id === provider_id && start < r.end && end > r.start);
      return { available: !clash };
    },
    async createSchedule({ booking_id, provider_id, start, end }) {
      reservations.push({ booking_id, provider_id, start, end });
    },
    async getSchedule(booking_id) {
      const r = reservations.find((x) => x.booking_id === booking_id);
      return r ? { start: r.start, end: r.end } : null;
    },
    async releaseSchedule(booking_id) {
      const i = reservations.findIndex((r) => r.booking_id === booking_id);
      if (i !== -1) reservations.splice(i, 1);
    },
        // Task 4: same shape as the real adapters: { services: { id: name }, providers: {...}, customers: {...} }.
    // An id without a name is left out (the service then shows null).
    async getNames({ serviceIds = [], providerIds = [], customerIds = [] } = {}) {
      const pick = (ids, lookup) => {
        const out = {};
        for (const id of ids) {
          const name = lookup(String(id));
          if (name) out[String(id)] = name;
        }
        return out;
      };
      return {
        services: pick(serviceIds, (id) => services.find((s) => s.id === id)?.name),
        providers: pick(providerIds, (id) => providers.find((p) => p.id === id)?.name),
        customers: pick(customerIds, (id) => customerNames[id]),
      };
    },
    // Same as getSchedule, for many bookings at once. Returns { bookingId: { start, end } }.
    async getSchedules(bookingIds = []) {
      const out = {};
      for (const id of bookingIds) {
        const r = reservations.find((x) => x.booking_id === id);
        if (r) out[id] = { start: r.start, end: r.end };
      }
      return out;
    },
    // TODO: Connect this to the leader's notification service notify() function. It should never throw an error.
    async notify(payload) {
      notifications.push(payload);
    },
    _notifications: notifications,
    _reservations: reservations,
  };
}

const MOCK_IDS = { MOCK_CUSTOMER_ID, MOCK_PROVIDER_ID, MOCK_PROVIDER2_ID, MOCK_SERVICE_ID, MOCK_INACTIVE_SERVICE_ID, MOCK_SERVICE_OF_PROVIDER2_ID };

module.exports = { createMockAdapters, adapters: createMockAdapters(), MOCK_IDS };