const { test } = require("node:test");
const assert = require("node:assert/strict");
const Provider = require("../src/models/Provider");
const payoutService = require("../src/services/payoutService");
const { payoutController } = require("../src/controllers/payoutController");
const { reviewPayout } = require("../src/services/adminProviderFinance.service");
const { NOTIFICATION_EVENT_TYPES, PAYOUT_STATUSES } = require("../src/constants/enums");
const { getDefaultService } = require("../src/services/notification.service");

test("payout request notification follows creation and targets the linked provider", async (t) => {
  const providerId = "507f1f77bcf86cd799439011";
  const userId = "provider-user";
  const payoutId = "507f1f77bcf86cd799439012";
  let notification;

  t.mock.method(Provider, "findOne", () => ({ lean: async () => ({ _id: providerId }) }));
  t.mock.method(Provider, "findById", () => ({ lean: async () => ({ user_id: userId }) }));
  t.mock.method(payoutService, "requestPayout", async () => ({ _id: payoutId }));
  t.mock.method(getDefaultService(), "notify", async (payload) => {
    notification = payload;
    return payload;
  });

  const response = {
    statusCode: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  await payoutController.requestPayout(
    { user: { _id: userId }, body: {} },
    response,
    (error) => { throw error; }
  );

  assert.equal(response.statusCode, 201);
  assert.equal(notification.recipientId, userId);
  assert.equal(notification.eventType, NOTIFICATION_EVENT_TYPES.PAYOUT_UPDATE);
  assert.equal(notification.relatedRecordId, payoutId);
});

test("admin payout rejection notifies after commit without claiming a payout succeeded", async () => {
  const payoutId = "507f1f77bcf86cd799439012";
  const providerId = "507f1f77bcf86cd799439011";
  const userId = "provider-user";
  let committed = false;
  let notification;
  const payout = {
    _id: payoutId,
    provider_id: providerId,
    payout_status: PAYOUT_STATUSES.AWAITING_APPROVAL,
    payout_amount: 500,
    currency: "LKR"
  };

  const result = await reviewPayout(
    { id: payoutId, action: "reject", reason: "Needs correction", req: { user: { _id: "admin" } } },
    {
      PayoutModel: {
        findById: () => ({ lean: async () => ({ ...payout }) }),
        updateOne: async (_filter, update) => {
          Object.assign(payout, update.$set);
          return { modifiedCount: 1 };
        }
      },
      EarningsModel: { updateMany: async () => ({ modifiedCount: 0 }) },
      ProviderModel: { findById: () => ({ lean: async () => ({ user_id: userId }) }) },
      transaction: async (operation) => {
        const transactionResult = await operation({});
        committed = true;
        return transactionResult;
      },
      auditLogger: async () => {},
      notificationService: {
        notify: async (payload) => {
          assert.equal(committed, true);
          notification = payload;
          return payload;
        }
      }
    }
  );

  assert.equal(result.payout_status, PAYOUT_STATUSES.REJECTED);
  assert.equal(notification.recipientId, userId);
  assert.equal(notification.eventType, NOTIFICATION_EVENT_TYPES.PAYOUT_UPDATE);
  assert.equal(notification.relatedRecordId, payoutId);
  assert.equal(notification.title, "Payout request rejected");
  assert.match(notification.message, /rejected/i);
});
