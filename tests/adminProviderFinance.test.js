const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { test } = require("node:test");
const Payout = require("../src/models/Payout");
const Earnings = require("../src/models/Earnings");
const User = require("../src/models/User");
const { signAccessToken } = require("../src/utils/authUtils");
const app = require("../src/app");

test("admin finance routes protect payout and earnings records and return reporting fields", async (t) => {
  process.env.JWT_SECRET = randomUUID();
  const admin = { _id: "finance-admin", user_role: "Administrator", account_status: "Active" };
  const customer = { _id: "finance-customer", user_role: "Customer", account_status: "Active" };
  t.mock.method(User, "findById", async (id) => id === admin._id ? admin : customer);

  const recordId = "507f1f77bcf86cd799439011";
  const providerId = "507f1f77bcf86cd799439012";
  const payout = { _id: recordId, provider_id: providerId, payout_reference: "P-1", payout_status: "Pending", payout_amount: 500, currency: "LKR", destination_ref: "private-destination" };
  const earning = { _id: recordId, provider_id: providerId, earnings_status: "Available", earnings_amount: 400, currency: "LKR", commission_amount: 100 };

  function query(record, asList) {
    let fields;
    let populate;
    const chain = {
      select(projection) { fields = projection.split(" "); return chain; },
      populate(options) { populate = options; return chain; },
      sort() { return chain; },
      skip() { return chain; },
      limit() { return chain; },
      lean() {
        if (!record) return Promise.resolve(null);
        const projected = Object.fromEntries(Object.entries(record).filter(([key]) => key === "_id" || fields.includes(key)));
        projected.provider_id = populate.transform({ user_id: { first_name: "Sample", last_name: "Provider" } }, providerId);
        return Promise.resolve(asList ? [projected] : projected);
      }
    };
    return chain;
  }

  for (const [model, row] of [[Payout, payout], [Earnings, earning]]) {
    t.mock.method(model, "find", (filter) => {
      assert.equal(filter.provider_id, providerId);
      assert.equal(filter[row === payout ? "payout_status" : "earnings_status"], row === payout ? "Pending" : "Available");
      const date = filter[row === payout ? "created_at" : "calculated_at"];
      assert.equal(date.$gte.toISOString(), "2026-12-08T18:30:00.000Z");
      assert.equal(date.$lt.toISOString(), "2026-12-09T18:30:00.000Z");
      return query(row, true);
    });
    t.mock.method(model, "countDocuments", async () => 1);
    t.mock.method(model, "findById", (id) => query(id === recordId ? row : null, false));
  }

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/admin`;
  const get = (path, user) => fetch(base + path, user ? { headers: { Authorization: `Bearer ${signAccessToken(user)}` } } : {});

  assert.equal((await get("/payouts")).status, 401);
  assert.equal((await get("/earnings", customer)).status, 403);
  assert.equal((await get("/payouts/" + recordId, customer)).status, 403);
  assert.equal((await get("/payouts?status=Available", admin)).status, 400);
  assert.equal((await get("/earnings?from=2026-12-10&to=2026-12-09", admin)).status, 400);
  assert.equal((await get("/earnings/" + providerId, admin)).status, 404);

  for (const [path, status] of [["payouts", "Pending"], ["earnings", "Available"]]) {
    const result = await get(`/${path}?providerId=${providerId}&status=${status}&from=2026-12-09&to=2026-12-09`, admin);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const payload = await result.json();
    assert.equal(payload.pagination.total, 1);
    assert.deepEqual(payload.data[0].provider_id, { id: providerId, name: "Sample Provider" });
    assert.equal("destination_ref" in payload.data[0], false);
    const detail = await get(`/${path}/${recordId}`, admin);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).data.destination_ref, undefined);
  }
});
