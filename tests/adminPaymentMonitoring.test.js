const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { test } = require("node:test");
const Transaction = require("../src/models/Transaction");
const User = require("../src/models/User");
const { signAccessToken } = require("../src/utils/authUtils");
const { countTransactionsNeedingAttention } = require("../src/services/adminPaymentMonitoring.service");
const app = require("../src/app");

test("admin payment routes validate filters, enforce access, and project monitoring fields", async (t) => {
  process.env.JWT_SECRET = randomUUID();
  const admin = { _id: "admin-test", user_role: "Administrator", account_status: "Active" };
  const customer = { _id: "customer-test", user_role: "Customer", account_status: "Active" };
  t.mock.method(User, "findById", async (id) => id === admin._id ? admin : customer);

  const id = "507f1f77bcf86cd799439011";
  const record = {
    _id: id, transaction_reference: "TXN-1", amount: 1500, currency: "LKR",
    status: "Confirmed", service_name: "Plumbing", provider_name: "Provider",
    service_category: "Repairs", customer_email: "customer@example.test",
    card_last4: "0000", cardholder_name: "Test", confirmation_code_hash: "test-hash"
  };

  function queryFor(value) {
    let projection;
    const query = {
      select(fields) { projection = fields.split(" "); return query; },
      sort(sort) { assert.deepEqual(sort, { created_at: -1, _id: -1 }); return query; },
      skip(skip) { assert.equal(skip, 1); return query; },
      limit(limit) { assert.equal(limit, 1); return query; },
      async lean() {
        const project = (doc) => Object.fromEntries(Object.entries(doc)
          .filter(([key]) => key === "_id" || projection.includes(key)));
        return Array.isArray(value) ? value.map(project) : value && project(value);
      }
    };
    return query;
  }

  let seenFilter;
  t.mock.method(Transaction, "find", (filter) => {
    seenFilter = filter;
    return queryFor([record]);
  });
  t.mock.method(Transaction, "countDocuments", async (filter) => {
    assert.deepEqual(filter, seenFilter);
    return 2;
  });
  t.mock.method(Transaction, "findById", (requestedId) => queryFor(requestedId === id ? record : null));

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/admin/payments`;
  const get = (path, user) => fetch(url + path, user
    ? { headers: { Authorization: `Bearer ${signAccessToken(user)}` } }
    : {}
  );

  assert.equal((await get("")).status, 401);
  assert.equal((await get("", customer)).status, 403);
  assert.equal((await get("/" + id, customer)).status, 403);
  assert.equal((await get("?status=Successful", admin)).status, 400);
  assert.equal((await get("?from=2026-12-09&to=2026-12-08", admin)).status, 400);
  assert.equal((await get("/invalid", admin)).status, 400);

  const list = await get("?page=2&limit=1&status=Confirmed&search=TXN.%2B&from=2026-12-08&to=2026-12-08", admin);
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "no-store");
  const listBody = await list.json();
  assert.deepEqual(listBody.pagination, { page: 2, limit: 1, total: 2, totalPages: 2 });
  assert.equal(seenFilter.status, "Confirmed");
  const pattern = seenFilter.$or[0].transaction_reference;
  assert.equal(pattern.test("TXN.+"), true);
  assert.equal(pattern.test("TXN123"), false);
  assert.equal(seenFilter.created_at.$gte.toISOString(), "2026-12-07T18:30:00.000Z");
  assert.equal(seenFilter.created_at.$lt.toISOString(), "2026-12-08T18:30:00.000Z");
  assert.equal(listBody.data[0].service_category, undefined);

  const details = await get("/" + id, admin);
  assert.equal(details.status, 200);
  assert.equal(details.headers.get("cache-control"), "no-store");
  const detailBody = await details.json();
  assert.equal(detailBody.data.service_category, "Repairs");
  for (const doc of [listBody.data[0], detailBody.data]) {
    assert.equal(doc.transaction_reference, "TXN-1");
    for (const key of ["customer_email", "card_last4", "cardholder_name", "confirmation_code_hash"]) {
      assert.equal(key in doc, false);
    }
  }
  assert.equal((await get("/507f1f77bcf86cd799439012", admin)).status, 404);
});

test("dashboard payment attention counts pending checkout verification and failures", async () => {
  const count = await countTransactionsNeedingAttention({
    TransactionModel: { countDocuments: async (filter) => {
      assert.deepEqual(filter, { status: { $in: ["Pending Verification", "Failed"] } });
      return 3;
    } }
  });
  assert.equal(count, 3);
});
