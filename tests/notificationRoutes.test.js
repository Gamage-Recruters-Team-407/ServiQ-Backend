const { test } = require("node:test");
const assert = require("node:assert/strict");
const notificationRoutes = require("../src/routes/notification.routes");
const notificationController = require("../src/controllers/notification.controller");
const { getDefaultService, createNotificationService } = require("../src/services/notification.service");

test("notification query and ID validation return 400 and retain the response envelope", async (t) => {
  const listLayer = notificationRoutes.stack.find((layer) => layer.route?.path === "/");
  const readLayer = notificationRoutes.stack.find((layer) => layer.route?.path === "/:id/read");
  const validateQuery = listLayer.route.stack[0].handle;
  const validateId = readLayer.route.stack[0].handle;
  const malformedQueryError = await new Promise((resolve) => {
    validateQuery({ query: { page: "invalid" } }, {}, resolve);
  });
  const malformedIdError = await new Promise((resolve) => {
    validateId({ params: { id: "not-an-object-id" } }, {}, resolve);
  });

  assert.equal(malformedQueryError.statusCode, 400);
  assert.equal(malformedQueryError.code, "VALIDATION_ERROR");
  assert.equal(malformedIdError.statusCode, 400);
  assert.equal(malformedIdError.code, "VALIDATION_ERROR");

  const userId = "507f1f77bcf86cd799439011";
  const service = getDefaultService();
  t.mock.method(service, "list", async (recipientId) => {
    assert.equal(recipientId, userId);
    return { items: [], meta: { page: 1, limit: 20, total: 0, pages: 1, unread_count: 0 } };
  });
  t.mock.method(service, "markRead", async (recipientId, id) => {
    assert.equal(recipientId, userId);
    return { id, read: true };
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

  await notificationController.list(
    { user: { id: userId }, valid: { query: {} } },
    response
  );
  assert.deepEqual(response.body, {
    success: true,
    data: [],
    meta: { page: 1, limit: 20, total: 0, pages: 1, unread_count: 0 }
  });
  await notificationController.markRead(
    { user: { id: userId }, valid: { params: { id: userId } } },
    response
  );
  assert.deepEqual(response.body.data, { id: userId, read: true });
});

test("notification list and read writes are scoped to the authenticated recipient", async () => {
  const filters = [];
  const query = (result) => ({
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    lean: async () => result
  });
  const service = createNotificationService({
    Notification: {
      countDocuments: async (filter) => {
        filters.push(filter);
        return 0;
      },
      find: (filter) => {
        filters.push(filter);
        return query([]);
      },
      findOneAndUpdate: (filter) => {
        filters.push(filter);
        return query(null);
      },
      findOne: (filter) => {
        filters.push(filter);
        return query(null);
      }
    }
  });

  await service.list("recipient-a", { page: 1, limit: 10 });
  await assert.rejects(() => service.markRead("recipient-a", "notification-id"), {
    code: "NOTIFICATION_NOT_FOUND"
  });
  assert.ok(filters.length >= 5);
  assert.ok(filters.every((filter) => filter.recipient_id === "recipient-a"));
});
