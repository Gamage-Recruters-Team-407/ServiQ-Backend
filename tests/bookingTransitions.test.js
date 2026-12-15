// Tests for checking booking status transition rules. No database or server is required.
// Run: node --test tests/bookingTransitions.test.js
const test = require("node:test");
const assert = require("node:assert/strict");

const { BOOKING_STATUSES: S } = require("../src/constants/enums");
const {
  canTransition,
  canActorTransition,
  requiresReason,
  getAllowedNextStatuses,
} = require("../src/constants/bookingTransitions");

test("a new request can be accepted, rejected or cancelled", () => {
  assert.equal(canTransition(S.REQUESTED, S.ACCEPTED), true);
  assert.equal(canTransition(S.REQUESTED, S.REJECTED), true);
  assert.equal(canTransition(S.REQUESTED, S.CANCELLED), true);
});

test("the normal flow goes Accepted -> Confirmed -> In Progress -> Completed", () => {
  assert.equal(canTransition(S.ACCEPTED, S.CONFIRMED), true);
  assert.equal(canTransition(S.CONFIRMED, S.IN_PROGRESS), true);
  assert.equal(canTransition(S.IN_PROGRESS, S.COMPLETED), true);
});

test("steps cannot be skipped or reversed", () => {
  assert.equal(canTransition(S.REQUESTED, S.COMPLETED), false);
  assert.equal(canTransition(S.REQUESTED, S.CONFIRMED), false);
  assert.equal(canTransition(S.COMPLETED, S.ACCEPTED), false);
  assert.equal(canTransition(S.IN_PROGRESS, S.CANCELLED), false);
});

test("Rejected and Cancelled are final", () => {
  for (const to of Object.values(S)) {
    assert.equal(canTransition(S.REJECTED, to), false);
    assert.equal(canTransition(S.CANCELLED, to), false);
  }
});

test("only the provider can accept or reject", () => {
  assert.equal(canActorTransition(S.ACCEPTED, "provider"), true);
  assert.equal(canActorTransition(S.ACCEPTED, "customer"), false);
  assert.equal(canActorTransition(S.REJECTED, "provider"), true);
  assert.equal(canActorTransition(S.REJECTED, "customer"), false);
});

test("the customer can cancel but cannot confirm or complete", () => {
  assert.equal(canActorTransition(S.CANCELLED, "customer"), true);
  assert.equal(canActorTransition(S.CONFIRMED, "customer"), false);
  assert.equal(canActorTransition(S.COMPLETED, "customer"), false);
});

test("other modules (system) move the booking forward", () => {
  assert.equal(canActorTransition(S.CONFIRMED, "system"), true);
  assert.equal(canActorTransition(S.IN_PROGRESS, "system"), true);
  assert.equal(canActorTransition(S.COMPLETED, "system"), true);
  assert.equal(canActorTransition(S.DISPUTED, "system"), true);
});

test("a reason is required for reject and cancel only", () => {
  assert.equal(requiresReason(S.REJECTED), true);
  assert.equal(requiresReason(S.CANCELLED), true);
  assert.equal(requiresReason(S.ACCEPTED), false);
});

test("allowed next statuses depend on who is asking", () => {
  assert.deepEqual(getAllowedNextStatuses(S.REQUESTED, "provider").sort(), [S.ACCEPTED, S.REJECTED].sort());
  assert.deepEqual(getAllowedNextStatuses(S.REQUESTED, "customer"), [S.CANCELLED]);
  assert.deepEqual(getAllowedNextStatuses(S.COMPLETED, "customer"), []);
});