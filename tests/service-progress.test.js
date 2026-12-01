const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { BOOKING_STATUSES } = require("../src/constants/enums");
const { isAllowedProgressTransition } = require("../src/services/serviceProgressRules");

describe("Service progress transitions", () => {
  it("allows confirmed bookings to move into progress", () => {
    assert.equal(
      isAllowedProgressTransition(BOOKING_STATUSES.CONFIRMED, BOOKING_STATUSES.IN_PROGRESS),
      true
    );
  });

  it("allows in-progress bookings to be marked complete", () => {
    assert.equal(
      isAllowedProgressTransition(BOOKING_STATUSES.IN_PROGRESS, BOOKING_STATUSES.COMPLETED),
      true
    );
  });

  it("rejects skipped or backwards transitions", () => {
    assert.equal(
      isAllowedProgressTransition(BOOKING_STATUSES.CONFIRMED, BOOKING_STATUSES.COMPLETED),
      false
    );
    assert.equal(
      isAllowedProgressTransition(BOOKING_STATUSES.COMPLETED, BOOKING_STATUSES.IN_PROGRESS),
      false
    );
  });
});
