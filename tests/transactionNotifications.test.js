const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");
const Transaction = require("../src/models/Transaction");
const User = require("../src/models/User");
const { NOTIFICATION_EVENT_TYPES, USER_ROLES } = require("../src/constants/enums");
const { getDefaultService } = require("../src/services/notification.service");
const { confirmTransaction } = require("../src/controllers/transactionController");

const TRANSACTION_ID = "665f00000000000000002101";
const CUSTOMER_ID = "665f00000000000000002102";
const CODE = "123456";

function hashCode(code) {
  return crypto.createHash("sha256").update(code).digest("hex");
}

function makeQuery(value) {
  const query = {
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

function makeTransaction({ userId = CUSTOMER_ID, status = "Pending Verification", verifiedCode = CODE } = {}) {
  return {
    _id: TRANSACTION_ID,
    user_id: userId,
    customer_email: "customer@example.test",
    transaction_reference: "TXN-TEST",
    status,
    confirmation_code_hash: hashCode(verifiedCode),
    confirmation_code_expires_at: new Date(Date.now() + 60_000),
    transaction_reference: "TXN-TEST",
    amount: 1250,
    currency: "LKR",
    service_name: "Test service",
    provider_name: "Test provider",
    card_brand: "Card",
    card_last4: "4242"
  };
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

function mockConfirmationWrite(t, transaction) {
  t.mock.method(Transaction, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.status, "Pending Verification");
    assert.equal(filter.confirmation_code_hash, transaction.confirmation_code_hash);
    Object.assign(transaction, update.$set);
    transaction.saved = true;
    return transaction;
  });
}

async function confirm(response, code = CODE, next = () => {}) {
  await confirmTransaction(
    { body: { transaction_id: TRANSACTION_ID, code } },
    response,
    next
  );
}

test("notifies the linked customer after transaction code verification, once", async (t) => {
  const transaction = makeTransaction();
  const notifications = [];
  t.mock.method(Transaction, "findOne", () => makeQuery(transaction));
  mockConfirmationWrite(t, transaction);
  t.mock.method(User, "findById", () => makeQuery({ user_role: USER_ROLES.CUSTOMER }));
  t.mock.method(getDefaultService(), "notify", async (payload) => {
    assert.equal(transaction.saved, true);
    notifications.push(payload);
  });

  const firstResponse = makeResponse();
  await confirm(firstResponse);
  assert.equal(firstResponse.statusCode, 200);
  assert.equal(firstResponse.body.data.status, "Confirmed");
  assert.equal(notifications.length, 1);
  assert.deepEqual(notifications[0], {
    recipientId: CUSTOMER_ID,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_STATUS_CHANGE,
    relatedRecordId: TRANSACTION_ID,
    title: "Transaction verified",
    message: "Your transaction confirmation code was verified."
  });

  const repeatedResponse = makeResponse();
  await confirm(repeatedResponse);
  assert.equal(repeatedResponse.statusCode, 200);
  assert.match(repeatedResponse.body.message, /already confirmed/i);
  assert.equal(notifications.length, 1);
});

test("does not notify for an unverified code or a non-customer transaction owner", async (t) => {
  const invalidTransaction = makeTransaction({ verifiedCode: "654321" });
  t.mock.method(Transaction, "findOne", () => makeQuery(invalidTransaction));
  const confirmationWrite = t.mock.method(Transaction, "findOneAndUpdate", async () => invalidTransaction);
  const notify = t.mock.method(getDefaultService(), "notify", async () => {});
  let verificationError;
  await confirm(makeResponse(), CODE, (error) => {
    verificationError = error;
  });
  assert.equal(verificationError?.code, "INVALID_CODE");
  assert.equal(confirmationWrite.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 0);

  const providerOwnedTransaction = makeTransaction();
  t.mock.method(Transaction, "findOne", () => makeQuery(providerOwnedTransaction));
  mockConfirmationWrite(t, providerOwnedTransaction);
  t.mock.method(User, "findById", () => makeQuery({ user_role: USER_ROLES.PROVIDER }));
  const response = makeResponse();
  await confirm(response);
  assert.equal(response.statusCode, 200);
  assert.equal(notify.mock.callCount(), 0);
});

test("notification lookup or delivery failures do not fail transaction confirmation", async (t) => {
  const lookupFailure = makeTransaction();
  t.mock.method(Transaction, "findOne", () => makeQuery(lookupFailure));
  mockConfirmationWrite(t, lookupFailure);
  t.mock.method(User, "findById", () => {
    throw new Error("user lookup unavailable");
  });
  const notify = t.mock.method(getDefaultService(), "notify", async () => {
    throw new Error("notification service unavailable");
  });
  const lookupResponse = makeResponse();
  await confirm(lookupResponse);
  assert.equal(lookupResponse.statusCode, 200);
  assert.equal(notify.mock.callCount(), 0);

  const deliveryFailure = makeTransaction();
  t.mock.method(Transaction, "findOne", () => makeQuery(deliveryFailure));
  mockConfirmationWrite(t, deliveryFailure);
  t.mock.method(User, "findById", () => makeQuery({ user_role: USER_ROLES.CUSTOMER }));
  const deliveryResponse = makeResponse();
  await confirm(deliveryResponse);
  assert.equal(deliveryResponse.statusCode, 200);
  assert.equal(notify.mock.callCount(), 1);
});

test("concurrent confirmation retries produce only one notification", async (t) => {
  const storedTransaction = makeTransaction();
  let updateCount = 0;
  let notificationCount = 0;
  t.mock.method(Transaction, "findOne", () => makeQuery({ ...storedTransaction }));
  t.mock.method(Transaction, "findOneAndUpdate", async (filter, update) => {
    if (storedTransaction.status !== "Pending Verification") return null;
    assert.equal(filter.confirmation_code_hash, storedTransaction.confirmation_code_hash);
    Object.assign(storedTransaction, update.$set);
    updateCount += 1;
    return { ...storedTransaction };
  });
  t.mock.method(User, "findById", () => makeQuery({ user_role: USER_ROLES.CUSTOMER }));
  t.mock.method(getDefaultService(), "notify", async () => {
    notificationCount += 1;
  });

  const responses = [makeResponse(), makeResponse()];
  await Promise.all(responses.map((response) => confirm(response)));

  assert.equal(updateCount, 1);
  assert.equal(notificationCount, 1);
  assert.deepEqual(responses.map((response) => response.body.message).sort(), [
    "Transaction already confirmed.",
    "Transaction confirmed successfully."
  ]);
});
