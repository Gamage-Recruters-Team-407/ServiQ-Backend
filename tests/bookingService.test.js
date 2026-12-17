// Tests for checking the rules of the booking service.
// No database or server is required (mock store and adapters are used).
// Run: node --test tests/bookingService.test.js
const test = require("node:test");
const assert = require("node:assert/strict");

const { createBookingService } = require("../src/services/bookingService");
const { createMockStore } = require("../src/services/bookingStore.mock");
const { createMockAdapters, MOCK_IDS } = require("../src/integrations/bookingOwnerAdapters.mock");

const NOW = Date.parse("2026-12-01T08:00:00Z");
const HOUR = 3600 * 1000;
const slot = (startHours, lengthHours = 2) => ({
  start: new Date(NOW + startHours * HOUR).toISOString(),
  end: new Date(NOW + (startHours + lengthHours) * HOUR).toISOString(),
});

const customer = { type: "customer", userId: "u-customer", customerId: MOCK_IDS.MOCK_CUSTOMER_ID };
const otherCustomer = { type: "customer", userId: "u-customer2", customerId: "665f00000000000000000102" };
const provider = { type: "provider", userId: "u-provider", providerId: MOCK_IDS.MOCK_PROVIDER_ID };
const otherProvider = { type: "provider", userId: "u-provider2", providerId: MOCK_IDS.MOCK_PROVIDER2_ID };
const admin = { type: "admin", userId: "u-admin" };
const system = { type: "system", userId: null };

function setup() {
  const store = createMockStore();
  const adapters = createMockAdapters();
  const svc = createBookingService({ store, adapters, now: () => NOW });
  return { store, adapters, svc };
}

const validInput = (overrides = {}) => ({
  service_id: MOCK_IDS.MOCK_SERVICE_ID,
  provider_id: MOCK_IDS.MOCK_PROVIDER_ID,
  service_location: { address: "12 Galle Road", city: "Colombo", postal_code: "00300" },
  service_requirements: "Please bring cleaning supplies",
  slot: slot(24),
  ...overrides,
});

const rejects = (promise, status, code) =>
  assert.rejects(promise, (e) => e.statusCode === status && e.code === code, `expected ${status} ${code}`);

test("a customer can request a booking (status Requested, price from the service)", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(customer, validInput({ total_amount: 1 })); // Ignore the price sent by the client.
  assert.equal(b.booking_status, "Requested");
  assert.equal(b.total_amount, 4500);
  assert.match(b.booking_reference, /^BKG-\d{8}-[0-9A-F]{6}$/);
  assert.deepEqual(b.allowed_actions, ["Cancelled"]);
});

test("creating a booking writes the first status history record and notifies the provider and the customer", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  const full = await svc.getBooking(customer, b.id);
  assert.equal(full.status_history.length, 1);
  assert.equal(full.status_history[0].from_status, null);
  assert.equal(full.status_history[0].to_status, "Requested");
  assert.equal(adapters._notifications.length, 2);
  assert.equal(adapters._notifications[0].eventType, "Booking Request");
  assert.equal(adapters._notifications[0].title, "New booking request");
  assert.equal(adapters._notifications[0].recipientId, "mock-provider-user");
  assert.equal(adapters._notifications[0].relatedRecordId, b.id);
  assert.equal(adapters._notifications[1].eventType, "Booking Request");
  assert.equal(adapters._notifications[1].title, "Booking request sent");
  assert.equal(adapters._notifications[1].recipientId, customer.userId);
  assert.equal(adapters._notifications[1].relatedRecordId, b.id);
});

test("a provider cannot create a booking, and bad input is rejected", async () => {
  const { svc, adapters } = setup();
  await rejects(svc.createBooking(provider, validInput()), 403, "FORBIDDEN");
  await rejects(svc.createBooking(customer, validInput({ slot: { start: "nope", end: "nope" } })), 400, "INVALID_SLOT");
  await rejects(svc.createBooking(customer, validInput({ slot: slot(-5) })), 400, "INVALID_SLOT");
  await rejects(svc.createBooking(customer, validInput({ service_id: "665f00000000000000000999" })), 404, "SERVICE_NOT_FOUND");
  await rejects(svc.createBooking(customer, validInput({ service_id: MOCK_IDS.MOCK_INACTIVE_SERVICE_ID })), 409, "SERVICE_UNAVAILABLE");
  await rejects(svc.createBooking(customer, validInput({ provider_id: MOCK_IDS.MOCK_PROVIDER2_ID })), 400, "PROVIDER_SERVICE_MISMATCH");
  await rejects(
    svc.createBooking(customer, validInput({ service_id: MOCK_IDS.MOCK_SERVICE_OF_PROVIDER2_ID, provider_id: MOCK_IDS.MOCK_PROVIDER2_ID })),
    409,
    "PROVIDER_UNAVAILABLE"
  );
  assert.equal(adapters._notifications.length, 0);
});

test("the same time slot cannot be booked twice, but a rejected booking frees it", async () => {
  const { svc } = setup();
  const first = await svc.createBooking(customer, validInput({ slot: slot(24) }));
  await rejects(svc.createBooking(otherCustomer, validInput({ slot: slot(25) })), 409, "SLOT_UNAVAILABLE"); // Overlapping time slots.
  await svc.rejectBooking(provider, first.id, { reason: "Not available that day" });
  const again = await svc.createBooking(otherCustomer, validInput({ slot: slot(25) }));
  assert.equal(again.booking_status, "Requested");
});

test("the provider accepts; then a second accept is refused (409)", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(customer, validInput());
  const accepted = await svc.acceptBooking(provider, b.id);
  assert.equal(accepted.booking_status, "Accepted");
  await rejects(svc.acceptBooking(provider, b.id), 409, "INVALID_STATUS_TRANSITION");
});

test("two simultaneous accepts: only one wins", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  const results = await Promise.allSettled([svc.acceptBooking(provider, b.id), svc.acceptBooking(provider, b.id)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.equal(adapters._notifications.length, 3);
  assert.equal(adapters._notifications[2].recipientId, "mock-customer-user");
  assert.equal(adapters._notifications[2].eventType, "Booking Acceptance or Rejection");
  assert.equal(adapters._notifications[2].relatedRecordId, b.id);
});

test("only the owner provider can answer, and customers cannot accept", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(customer, validInput());
  await rejects(svc.acceptBooking(otherProvider, b.id), 404, "BOOKING_NOT_FOUND");
  await rejects(svc.acceptBooking(customer, b.id), 403, "FORBIDDEN");
  await rejects(svc.getBooking(otherCustomer, b.id), 404, "BOOKING_NOT_FOUND");
});

test("rejecting needs a reason; the reason is stored and the customer is notified", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  const before = adapters._notifications.length;
  await rejects(svc.rejectBooking(provider, b.id, {}), 400, "REASON_REQUIRED");
  assert.equal(adapters._notifications.length, before);
  const r = await svc.rejectBooking(provider, b.id, { reason: "Fully booked" });
  assert.equal(r.booking_status, "Rejected");
  assert.equal(r.rejection_reason, "Fully booked");
  const notification = adapters._notifications[before];
  assert.equal(notification.recipientId, "mock-customer-user");
  assert.equal(notification.eventType, "Booking Acceptance or Rejection");
  assert.equal(notification.title, "Booking rejected");
  assert.equal(notification.relatedRecordId, b.id);
  assert.equal(notification.message, "Your booking request was rejected.");
  await rejects(svc.cancelBooking(customer, b.id, { reason: "Changed my mind" }), 409, "INVALID_STATUS_TRANSITION"); // Rejected is a final status.
  assert.equal(adapters._notifications.length, before + 1);
});

test("the customer can cancel with a reason; cancelled is final and frees the slot", async () => {
  const { svc, adapters, store } = setup();
  const b = await svc.createBooking(customer, validInput());
  await rejects(svc.cancelBooking(customer, b.id, {}), 400, "REASON_REQUIRED");
  const c = await svc.cancelBooking(customer, b.id, { reason: "Plans changed" });
  assert.equal(c.booking_status, "Cancelled");
  assert.equal(c.cancellation_reason, "Plans changed");
  assert.equal(c.cancelled_by, undefined); // not sent in the response (whitelist)
  assert.equal((await store.findById(b.id)).cancelled_by, "u-customer"); // still saved in the database
  assert.equal(adapters._reservations.length, 0);
  const notification = adapters._notifications[2];
  assert.equal(notification.recipientId, "mock-provider-user");
  assert.equal(notification.eventType, "Schedule or Service Update");
  assert.equal(notification.title, "Booking cancelled");
  assert.equal(notification.relatedRecordId, b.id);
  assert.equal(notification.message, "The customer cancelled the booking.");
  await rejects(svc.acceptBooking(provider, b.id), 409, "INVALID_STATUS_TRANSITION");
  assert.equal(adapters._notifications.length, 3);
});

test("other modules move the booking forward through transitionStatus", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  await svc.acceptBooking(provider, b.id);
  const beforeConfirmation = adapters._notifications.length;
  await svc.transitionStatus(system, b.id, "Confirmed");
  const confirmation = adapters._notifications[beforeConfirmation];
  assert.equal(confirmation.recipientId, "mock-customer-user");
  assert.equal(confirmation.eventType, "Schedule or Service Update");
  assert.equal(confirmation.title, "Booking confirmed");
  assert.equal(confirmation.relatedRecordId, b.id);
  assert.equal(confirmation.message, "Your booking has been confirmed.");
  await rejects(svc.transitionStatus(system, b.id, "Confirmed"), 409, "INVALID_STATUS_TRANSITION");
  assert.equal(adapters._notifications.length, beforeConfirmation + 1);
  await svc.transitionStatus(system, b.id, "In Progress");
  const done = await svc.transitionStatus(system, b.id, "Completed");
  assert.equal(done.booking_status, "Completed");
  await rejects(svc.cancelBooking(customer, b.id, { reason: "too late" }), 409, "INVALID_STATUS_TRANSITION");
  const full = await svc.getBooking(admin, b.id);
  assert.deepEqual(full.status_history.map((h) => h.to_status), ["Requested", "Accepted", "Confirmed", "In Progress", "Completed"]);
});

test("admin cancellation notifies both booking owners once", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  const before = adapters._notifications.length;

  const cancelled = await svc.cancelBooking(admin, b.id, { reason: "Administrative cancellation" });
  assert.equal(cancelled.booking_status, "Cancelled");
  const notifications = adapters._notifications.slice(before);
  assert.deepEqual(notifications.map((n) => n.recipientId), ["mock-customer-user", "mock-provider-user"]);
  for (const notification of notifications) {
    assert.equal(notification.eventType, "Schedule or Service Update");
    assert.equal(notification.title, "Booking cancelled");
    assert.equal(notification.relatedRecordId, b.id);
    assert.doesNotMatch(notification.message, /Administrative cancellation/);
  }

  await rejects(svc.cancelBooking(admin, b.id, { reason: "Administrative cancellation" }), 409, "INVALID_STATUS_TRANSITION");
  assert.equal(adapters._notifications.length, before + 2);
});

test("provider and system cancellation attempts remain forbidden and send no notification", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  const before = adapters._notifications.length;

  await rejects(svc.cancelBooking(provider, b.id, { reason: "Provider unavailable" }), 403, "FORBIDDEN");
  await rejects(svc.cancelBooking(system, b.id, { reason: "System cancellation" }), 403, "FORBIDDEN");
  assert.equal(adapters._notifications.length, before);
});

test("a customer cannot confirm or complete a booking", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(customer, validInput());
  await svc.acceptBooking(provider, b.id);
  await rejects(svc.transitionStatus(customer, b.id, "Confirmed"), 403, "FORBIDDEN");
});

test("modify changes only location and requirements, and not the schedule", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  const before = adapters._notifications.length;
  const m = await svc.modifyBooking(customer, b.id, { service_location: { city: "Kandy" }, service_requirements: "Updated" });
  assert.equal(m.service_location.city, "Kandy");
  assert.equal(m.service_location.address, "12 Galle Road"); // Keep the other existing fields unchanged.
  assert.equal(m.service_requirements, "Updated");
  assert.equal(adapters._notifications.length, before + 1);
  assert.equal(adapters._notifications[before].recipientId, "mock-provider-user");
  assert.equal(adapters._notifications[before].eventType, "Schedule or Service Update");
  assert.equal(adapters._notifications[before].relatedRecordId, b.id);
  await rejects(svc.modifyBooking(customer, b.id, { slot: slot(30) }), 400, "USE_RESCHEDULE");
  await rejects(svc.modifyBooking(customer, b.id, {}), 400, "VALIDATION_ERROR");
  await rejects(svc.modifyBooking(provider, b.id, { service_requirements: "x" }), 403, "FORBIDDEN");
  await svc.cancelBooking(customer, b.id, { reason: "No longer needed" });
  await rejects(svc.modifyBooking(customer, b.id, { service_requirements: "y" }), 409, "NOT_MODIFIABLE");
});

test("lists are scoped: customers see their own, providers use tabs, admins see all", async () => {
  const { svc } = setup();
  const a = await svc.createBooking(customer, validInput({ slot: slot(24) }));
  await svc.createBooking(otherCustomer, validInput({ slot: slot(48) }));
  await svc.acceptBooking(provider, a.id);

  const mine = await svc.listBookings(customer, { scope: "active" });
  assert.equal(mine.items.length, 1);
  assert.equal(mine.pagination.total, 1);
  assert.equal((await svc.listBookings(customer, { scope: "history" })).items.length, 0);

  assert.equal((await svc.listBookings(provider, { tab: "requests" })).items.length, 1);
  assert.equal((await svc.listBookings(provider, { tab: "accepted" })).items.length, 1);
  assert.equal((await svc.listBookings(admin, {})).items.length, 2);

  await rejects(svc.listBookings(customer, { scope: "weird" }), 400, "VALIDATION_ERROR");
  await rejects(svc.listBookings(provider, { tab: "weird" }), 400, "VALIDATION_ERROR");
  assert.equal((await svc.listBookings(customer, { scope: "history", status: "Requested" })).items.length, 0);
});

test("search and pagination work", async () => {
  const { svc } = setup();
  await svc.createBooking(customer, validInput({ slot: slot(24), service_location: { address: "1 Lake Road", city: "Kandy" } }));
  await svc.createBooking(otherCustomer, validInput({ slot: slot(48), service_location: { address: "9 Beach Road", city: "Galle" } }));
  const found = await svc.listBookings(admin, { search: "galle" });
  assert.equal(found.items.length, 1);
  const paged = await svc.listBookings(admin, { page: 1, limit: 1 });
  assert.equal(paged.items.length, 1);
  assert.equal(paged.pagination.total_pages, 2);
});

test("a failing notification never breaks the booking action", async () => {
  const { svc, adapters } = setup();
  adapters.notify = async () => {
    throw new Error("notification service is down");
  };
  const b = await svc.createBooking(customer, validInput());
  assert.equal(b.booking_status, "Requested");
  const accepted = await svc.acceptBooking(provider, b.id);
  assert.equal(accepted.booking_status, "Accepted");
});

test("a failing owner lookup never breaks a successful booking transition", async () => {
  const { svc, adapters } = setup();
  const b = await svc.createBooking(customer, validInput());
  adapters.getCustomer = async () => {
    throw new Error("customer lookup is down");
  };

  const accepted = await svc.acceptBooking(provider, b.id);
  assert.equal(accepted.booking_status, "Accepted");
  assert.equal(adapters._notifications.length, 2);
});


// ---------- Task 4: names, whitelist and privacy ----------

// Collects every key name inside an object (also inside nested objects and arrays).
const allKeys = (value, keys = []) => {
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      keys.push(k);
      allKeys(v, keys);
    }
  }
  return keys;
};

test("booking responses include service, provider and customer names (Task 4)", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(customer, validInput());
  assert.deepEqual(b.service, { id: MOCK_IDS.MOCK_SERVICE_ID, name: "Deep Home Cleaning" });
  assert.deepEqual(b.provider, { id: MOCK_IDS.MOCK_PROVIDER_ID, name: "Sunil Perera" });
  assert.deepEqual(b.customer, { id: MOCK_IDS.MOCK_CUSTOMER_ID, name: "Nimal Fernando" });

  const details = await svc.getBooking(customer, b.id);
  const customerList = await svc.listBookings(customer, {});
  const providerList = await svc.listBookings(provider, { tab: "requests" });
  const adminList = await svc.listBookings(admin, {});
  for (const view of [details, customerList.items[0], providerList.items[0], adminList.items[0]]) {
    assert.equal(view.service.name, "Deep Home Cleaning");
    assert.equal(view.provider.name, "Sunil Perera");
    assert.equal(view.customer.name, "Nimal Fernando");
  }
});

test("a missing name is null and the booking is still returned", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(otherCustomer, validInput()); // this mock customer has no name
  assert.deepEqual(b.customer, { id: otherCustomer.customerId, name: null });
  const details = await svc.getBooking(otherCustomer, b.id);
  assert.equal(details.customer.name, null);
  assert.equal(details.booking_status, "Requested");
});

test("if the name lookup fails, the names are null and the request still works", async () => {
  const { svc, adapters } = setup();
  adapters.getNames = async () => {
    throw new Error("names service is down");
  };
  const b = await svc.createBooking(customer, validInput());
  assert.equal(b.booking_status, "Requested");
  assert.equal(b.service.name, null);
  assert.equal(b.provider.name, null);
  assert.equal(b.customer.name, null);
});

test("responses send only the whitelisted fields: no email, phone or internal fields", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(customer, validInput());
  await svc.cancelBooking(customer, b.id, { reason: "Plans changed" });
  const details = await svc.getBooking(admin, b.id);

  const keys = allKeys(details);
  for (const key of keys) {
    assert.equal(/email|phone|password/i.test(key), false, `"${key}" must not be in the response`);
  }
  for (const key of ["cancelled_by", "created_at", "__v", "changed_by", "location"]) {
    assert.equal(keys.includes(key), false, `"${key}" must not be in the response`);
  }
  assert.ok("updated_at" in details, "updated_at is sent (the reviews pages use it)");
  assert.deepEqual(Object.keys(details.customer).sort(), ["id", "name"]);
  assert.deepEqual(Object.keys(details.provider).sort(), ["id", "name"]);
  assert.deepEqual(Object.keys(details.service).sort(), ["id", "name"]);
  for (const h of details.status_history) {
    assert.deepEqual(Object.keys(h).sort(), ["changed_at", "changed_by_role", "from_status", "reason", "to_status"]);
  }
});

test("a provider that is Active but not Verified cannot receive a booking", async () => {
  const { svc, adapters } = setup();
  const getProvider = adapters.getProvider;
  adapters.getProvider = async (id) => ({ ...(await getProvider(id)), verification_status: "Under Review" });
  await rejects(svc.createBooking(customer, validInput()), 409, "PROVIDER_UNAVAILABLE");
});

// Note: the mock adapters delete the time slot on reject/cancel, so those two are checked
// with the real database instead. The real adapters keep the time (status "Cancelled").
test("accept and modify responses include the schedule", async () => {
  const { svc } = setup();
  const b = await svc.createBooking(customer, validInput());
  const accepted = await svc.acceptBooking(provider, b.id);
  assert.ok(accepted.schedule && accepted.schedule.start, "accept response has a schedule");
  const modified = await svc.modifyBooking(customer, b.id, { service_requirements: "Bring a ladder" });
  assert.ok(modified.schedule && modified.schedule.start, "modify response has a schedule");
});