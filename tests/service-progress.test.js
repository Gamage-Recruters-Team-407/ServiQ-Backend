const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const {
  BOOKING_STATUSES,
  CUSTOMER_STATUSES,
  SERVICE_COMPLETION_STATUSES,
  USER_ROLES,
  NOTIFICATION_EVENT_TYPES
} = require("../src/constants/enums");
const { isAllowedProgressTransition } = require("../src/services/serviceProgressRules");
const { Booking, Customer, Notification, Provider, Review, ServiceCompletion } = require("../src/models");
const { getDefaultService } = require("../src/services/notification.service");
const { updateProgress, confirmCompletion } = require("../src/controllers/serviceProgressController");

const BOOKING_ID = "665f00000000000000001101";
const CUSTOMER_PROFILE_ID = "665f00000000000000001102";
const PROVIDER_PROFILE_ID = "665f00000000000000001103";
const SERVICE_ID = "665f00000000000000001106";
const CUSTOMER_USER_ID = "665f00000000000000001104";
const PROVIDER_USER_ID = "665f00000000000000001105";

function makeQuery(value) {
  const query = {
    session() {
      return query;
    },
    select() {
      return query;
    },
    lean() {
      return Promise.resolve(value);
    },
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    }
  };
  return query;
}

function makeResponse() {
  return {
    statusCode: null,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

function replace(target, key, value, restores) {
  const original = target[key];
  target[key] = value;
  restores.push(() => {
    target[key] = original;
  });
}

function makeHarness(options = {}) {
  const restores = [];
  const notifications = [];
  const notificationAttempts = [];
  const booking = {
    _id: BOOKING_ID,
    customer_id: CUSTOMER_PROFILE_ID,
    provider_id: PROVIDER_PROFILE_ID,
    service_id: SERVICE_ID,
    booking_status: options.bookingStatus || BOOKING_STATUSES.CONFIRMED,
    async save() {}
  };
  const customer = {
    _id: CUSTOMER_PROFILE_ID,
    user_id: CUSTOMER_USER_ID,
    account_status: CUSTOMER_STATUSES.ACTIVE
  };
  const provider = { _id: PROVIDER_PROFILE_ID, user_id: PROVIDER_USER_ID };
  const completion = {
    booking_id: BOOKING_ID,
    customer_id: CUSTOMER_PROFILE_ID,
    provider_id: PROVIDER_PROFILE_ID,
    current_status: options.completionStatus || SERVICE_COMPLETION_STATUSES.CONFIRMED,
    completion_confirmation: false,
    milestones: []
  };
  const session = {
    async withTransaction(work) {
      await work();
      if (options.failTransaction) throw new Error("transaction rolled back");
    },
    async endSession() {}
  };
  const notificationService = getDefaultService();

  replace(mongoose, "startSession", async () => session, restores);
  replace(Provider, "findOne", async () => options.providerMissing ? null : provider, restores);
  replace(Customer, "findOne", () => makeQuery(options.customerMissing ? null : customer), restores);
  replace(Booking, "findOne", () => makeQuery(options.bookingMissing ? null : booking), restores);
  replace(Booking, "findById", () => makeQuery(booking), restores);
  replace(Customer, "findById", () => {
    if (options.customerLookupFails) throw new Error("customer lookup failed");
    return makeQuery(customer);
  }, restores);
  replace(Provider, "findById", () => makeQuery(provider), restores);
  replace(ServiceCompletion, "findOneAndUpdate", async (filter, update, writeOptions = {}) => {
    if (writeOptions.session) {
      Object.assign(completion, update.$set);
      if (update.$setOnInsert) Object.assign(completion, update.$setOnInsert);
      if (update.$push?.milestones) completion.milestones.push(update.$push.milestones);
      return completion;
    }
    if (
      completion.current_status !== SERVICE_COMPLETION_STATUSES.COMPLETED ||
      completion.completion_confirmation
    ) {
      return null;
    }
    Object.assign(completion, update.$set);
    return completion;
  }, restores);
  replace(ServiceCompletion, "findOne", () => makeQuery(completion), restores);
  replace(Review, "findOne", () => makeQuery(null), restores);
  replace(Notification, "findOne", () => makeQuery(null), restores);
  replace(notificationService, "notify", async (payload) => {
    notificationAttempts.push(payload);
    if (options.notificationFails) throw new Error("notification service unavailable");
    notifications.push(payload);
  }, restores);

  return {
    booking,
    completion,
    notifications,
    notificationAttempts,
    restore() {
      restores.reverse().forEach((restoreValue) => restoreValue());
    }
  };
}

async function withHarness(options, run) {
  const harness = makeHarness(options);
  try {
    await run(harness);
  } finally {
    harness.restore();
  }
}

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

describe("Service progress notifications", () => {
  it("notifies the customer when the provider starts service", async () => {
    await withHarness({}, async (harness) => {
      const response = makeResponse();
      await updateProgress(
        {
          params: { bookingId: BOOKING_ID },
          body: { status: BOOKING_STATUSES.IN_PROGRESS },
          user: { _id: PROVIDER_USER_ID, user_role: USER_ROLES.PROVIDER }
        },
        response
      );

      assert.equal(response.statusCode, 200);
      assert.equal(harness.booking.booking_status, BOOKING_STATUSES.IN_PROGRESS);
      assert.equal(harness.completion.current_status, BOOKING_STATUSES.IN_PROGRESS);
      assert.equal(harness.notifications.length, 1);
      assert.deepEqual(harness.notifications[0], {
        recipientId: CUSTOMER_USER_ID,
        eventType: NOTIFICATION_EVENT_TYPES.SCHEDULE_OR_SERVICE_UPDATE,
        relatedRecordId: BOOKING_ID,
        title: "Service started",
        message: "Your provider has started work on your service."
      });
    });
  });

  it("notifies the customer when service is completed and does not duplicate on a repeated status", async () => {
    await withHarness({ bookingStatus: BOOKING_STATUSES.IN_PROGRESS }, async (harness) => {
      const request = {
        params: { bookingId: BOOKING_ID },
        body: { status: BOOKING_STATUSES.COMPLETED },
        user: { _id: PROVIDER_USER_ID, user_role: USER_ROLES.PROVIDER }
      };
      const response = makeResponse();
      await updateProgress(request, response);

      assert.equal(response.statusCode, 200);
      assert.equal(harness.notifications.length, 2);
      assert.deepEqual(harness.notifications[0], {
        recipientId: CUSTOMER_USER_ID,
        eventType: NOTIFICATION_EVENT_TYPES.SERVICE_COMPLETION,
        relatedRecordId: BOOKING_ID,
        title: "Service completed",
        message: "Your provider marked the service as complete. Please confirm completion."
      });
      assert.deepEqual(harness.notifications[1], {
        recipientId: CUSTOMER_USER_ID,
        eventType: NOTIFICATION_EVENT_TYPES.REVIEW_REQUEST,
        relatedRecordId: BOOKING_ID,
        title: "Share your service review",
        message: "Your service is complete. You can now submit a review."
      });

      const repeatedResponse = makeResponse();
      await updateProgress(request, repeatedResponse);
      assert.equal(repeatedResponse.statusCode, 409);
      assert.equal(harness.notifications.length, 2);
    });
  });

  it("notifies the provider after the customer confirms completion and suppresses repeated confirmation", async () => {
    await withHarness({
      bookingStatus: BOOKING_STATUSES.COMPLETED,
      completionStatus: SERVICE_COMPLETION_STATUSES.COMPLETED
    }, async (harness) => {
      const request = {
        params: { bookingId: BOOKING_ID },
        user: { _id: CUSTOMER_USER_ID, user_role: USER_ROLES.CUSTOMER }
      };
      const response = makeResponse();
      await confirmCompletion(request, response);

      assert.equal(response.statusCode, 200);
      assert.equal(harness.notifications.length, 1);
      assert.deepEqual(harness.notifications[0], {
        recipientId: PROVIDER_USER_ID,
        eventType: NOTIFICATION_EVENT_TYPES.SERVICE_COMPLETION,
        relatedRecordId: BOOKING_ID,
        title: "Service completion confirmed",
        message: "The customer confirmed service completion."
      });

      const repeatedResponse = makeResponse();
      await confirmCompletion(request, repeatedResponse);
      assert.equal(repeatedResponse.statusCode, 409);
      assert.equal(harness.notifications.length, 1);
    });
  });

  it("does not notify after unauthorized, invalid, or failed completion operations", async () => {
    await withHarness({ providerMissing: true }, async (harness) => {
      const response = makeResponse();
      await updateProgress(
        {
          params: { bookingId: BOOKING_ID },
          body: { status: BOOKING_STATUSES.IN_PROGRESS },
          user: { _id: PROVIDER_USER_ID, user_role: USER_ROLES.PROVIDER }
        },
        response
      );
      assert.equal(response.statusCode, 403);
      assert.equal(harness.notifications.length, 0);
    });

    await withHarness({}, async (harness) => {
      const response = makeResponse();
      await updateProgress(
        {
          params: { bookingId: BOOKING_ID },
          body: { status: BOOKING_STATUSES.COMPLETED },
          user: { _id: PROVIDER_USER_ID, user_role: USER_ROLES.PROVIDER }
        },
        response
      );
      assert.equal(response.statusCode, 409);
      assert.equal(harness.notifications.length, 0);
    });

    await withHarness({
      bookingStatus: BOOKING_STATUSES.COMPLETED,
      completionStatus: SERVICE_COMPLETION_STATUSES.IN_PROGRESS
    }, async (harness) => {
      const response = makeResponse();
      await confirmCompletion(
        {
          params: { bookingId: BOOKING_ID },
          user: { _id: CUSTOMER_USER_ID, user_role: USER_ROLES.CUSTOMER }
        },
        response
      );
      assert.equal(response.statusCode, 409);
      assert.equal(harness.notifications.length, 0);
    });
  });

  it("does not notify when the progress transaction rolls back", async () => {
    await withHarness({ failTransaction: true }, async (harness) => {
      await assert.rejects(
        updateProgress(
          {
            params: { bookingId: BOOKING_ID },
            body: { status: BOOKING_STATUSES.IN_PROGRESS },
            user: { _id: PROVIDER_USER_ID, user_role: USER_ROLES.PROVIDER }
          },
          makeResponse()
        ),
        /transaction rolled back/
      );
      assert.equal(harness.notifications.length, 0);
    });
  });

  it("keeps successful completion operations successful when notification delivery fails", async () => {
    await withHarness({ notificationFails: true }, async (harness) => {
      const response = makeResponse();
      await updateProgress(
        {
          params: { bookingId: BOOKING_ID },
          body: { status: BOOKING_STATUSES.IN_PROGRESS },
          user: { _id: PROVIDER_USER_ID, user_role: USER_ROLES.PROVIDER }
        },
        response
      );
      assert.equal(response.statusCode, 200);
      assert.equal(harness.notificationAttempts.length, 1);
      assert.equal(harness.notifications.length, 0);
    });
  });

  it("keeps a successful progress update when recipient lookup fails", async () => {
    await withHarness({ customerLookupFails: true }, async (harness) => {
      const response = makeResponse();
      await updateProgress(
        {
          params: { bookingId: BOOKING_ID },
          body: { status: BOOKING_STATUSES.IN_PROGRESS },
          user: { _id: PROVIDER_USER_ID, user_role: USER_ROLES.PROVIDER }
        },
        response
      );
      assert.equal(response.statusCode, 200);
      assert.equal(harness.notifications.length, 0);
    });
  });
});
