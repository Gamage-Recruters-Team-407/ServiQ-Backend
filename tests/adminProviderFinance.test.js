const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { test } = require("node:test");
const Payout = require("../src/models/Payout");
const Earnings = require("../src/models/Earnings");
const Provider = require("../src/models/Provider");
const User = require("../src/models/User");
const AuditLog = require("../src/models/AuditLog");
const { signAccessToken } = require("../src/utils/authUtils");
const app = require("../src/app");

test("admin finance routes protect payout and earnings records and return reporting fields", async (t) => {
  process.env.JWT_SECRET = randomUUID();
  const admin = { _id: "finance-admin", user_role: "Administrator", account_status: "Active" };
  const customer = { _id: "finance-customer", user_role: "Customer", account_status: "Active" };
  t.mock.method(User, "findById", async (id) => id === admin._id ? admin : customer);

  const recordId = "507f1f77bcf86cd799439011";
  const providerId = "507f1f77bcf86cd799439012";
  t.mock.method(Provider, "findById", (id) => {
    assert.equal(id, providerId);
    return { lean: async () => ({ account_status: "Active" }) };
  });
  const payout = { _id: recordId, provider_id: providerId, payout_reference: "P-1", payout_status: "Pending", payout_amount: 500, currency: "LKR", destination_ref: "private-destination" };
  const earning = { _id: recordId, provider_id: providerId, payout_id: recordId, earnings_status: "Available", earnings_amount: 400, currency: "LKR", commission_amount: 100 };
  let payoutSort;

  function query(record, asList) {
    let fields;
    let populate;
    const chain = {
      select(projection) { fields = projection.split(" "); return chain; },
      populate(options) { populate = options; return chain; },
      sort(value) { if (record === payout && asList) payoutSort = value; return chain; },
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
      if (row === payout && filter._id) {
        assert.deepEqual(filter._id, { $in: [recordId] });
        return { select: () => ({ lean: async () => [payout] }) };
      }
      if (row === earning && filter.payout_id) {
        assert.equal(filter.payout_id, recordId);
        return { select: () => ({ lean: async () => [earning, { ...earning, earnings_amount: 50 }, { ...earning, earnings_status: "On Hold", earnings_amount: 100 }] }) };
      }
      assert.equal(filter.provider_id, providerId);
      assert.equal(filter[row === payout ? "payout_status" : "earnings_status"], row === payout ? "Pending" : "Available");
      if (row === payout) assert.equal(filter.payout_reference.source, "P\\.\\+");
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
    const payoutFilters = path === "payouts" ? "&search=P.%2B&sortOrder=asc" : "";
    const result = await get(`/${path}?providerId=${providerId}&status=${status}&from=2026-12-09&to=2026-12-09${payoutFilters}`, admin);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const payload = await result.json();
    assert.equal(payload.pagination.total, 1);
    if (path === "payouts") {
      assert.equal(payload.statusCounts["Awaiting Approval"], 1);
      assert.equal(payload.statusCounts.Failed, 1);
      assert.deepEqual(payoutSort, { created_at: 1, _id: 1 });
    } else {
      assert.deepEqual(payload.data[0].linked_payout, { id: recordId, reference: "P-1", status: "Pending" });
    }
    assert.deepEqual(payload.data[0].provider_id, { id: providerId, name: "Sample Provider" });
    assert.equal("destination_ref" in payload.data[0], false);
    const detail = await get(`/${path}/${recordId}`, admin);
    assert.equal(detail.status, 200);
    const { data } = await detail.json();
    assert.equal(data.destination_ref, undefined);
    if (path === "payouts") {
      assert.equal(data.eligibility.destinationConfigured, true);
      assert.equal(data.eligibility.providerAccountStatus, "Active");
      assert.equal(data.eligibility.eligibleLinkedTotal, 450);
      assert.equal(data.eligibility.shortfall, 50);
      assert.ok(data.eligibility.issue);
    }
  }
  t.mock.method(Earnings, "find", (filter) => {
    assert.deepEqual(filter, { payout_id: recordId });
    return query({ ...earning, payout_id: recordId }, true);
  });
  const linked = await get(`/payouts/${recordId}/earnings`, admin);
  assert.equal(linked.status, 200);
  assert.equal((await linked.json()).data[0].payout_id, recordId);

  payout.payout_status = "Rejected";
  payout.failure_reason = "Payout verification failed";
  const rejectedDetail = await get(`/payouts/${recordId}`, admin);
  assert.equal(rejectedDetail.status, 200);
  const { data } = await rejectedDetail.json();
  assert.equal(data.rejection_reason, payout.failure_reason);
  assert.equal(data.failure_reason, undefined);

  payout.failure_reason = "Transfer destination rejected the payout";
  payout.external_txn_ref = "TRANSFER-17";
  for (const status of ["Failed", "Requires Review"]) {
    payout.payout_status = status;
    const detail = await get(`/payouts/${recordId}`, admin);
    assert.equal(detail.status, 200);
    const { data: investigation } = await detail.json();
    assert.equal(investigation.failure_reason, payout.failure_reason);
    assert.equal(investigation.external_txn_ref, payout.external_txn_ref);
    assert.equal(investigation.rejection_reason, undefined);
    assert.equal(investigation.destination_ref, undefined);
  }
});

test("admin payout reviews validate eligibility and record one atomic decision", async (t) => {
  process.env.JWT_SECRET = randomUUID();
  const admin = { _id: "507f1f77bcf86cd799439010", user_role: "Administrator", account_status: "Active" };
  const customer = { _id: "507f1f77bcf86cd799439011", user_role: "Customer", account_status: "Active" };
  const id = "507f1f77bcf86cd799439012";
  const providerId = "507f1f77bcf86cd799439013";
  const session = {};
  const auditEntries = [];
  let payout = { _id: id, provider_id: providerId, payout_amount: 500, currency: "LKR", payout_status: "Pending", destination_ref: "private-destination" };
  let earningsAmount = 400;
  let providerStatus = "Active";
  let linkedEarnings = [
    { payout_id: id, provider_id: providerId, currency: "LKR", earnings_status: "Available" },
    { payout_id: id, provider_id: providerId, currency: "LKR", earnings_status: "Paid Out" }
  ];
  let failAudit = false;
  t.mock.method(User, "findById", async (actorId) => actorId === admin._id ? admin : customer);
  t.mock.method(Provider, "findById", (recordId, fields, options) => {
    assert.equal(recordId, providerId);
    assert.equal(fields, "account_status");
    assert.equal(options.session, session);
    return { lean: async () => ({ account_status: providerStatus }) };
  });
  t.mock.method(Payout.db, "transaction", async (callback) => {
    const original = payout;
    const originalEarnings = linkedEarnings;
    try {
      return await callback(session);
    } catch (error) {
      payout = original;
      linkedEarnings = originalEarnings;
      throw error;
    }
  });
  t.mock.method(Payout, "findById", (recordId, _fields, options) => {
    assert.equal(options.session, session);
    return { lean: async () => recordId === id ? payout : null };
  });
  t.mock.method(Payout, "updateOne", async (filter, { $set }, options) => {
    assert.equal(options.session, session);
    assert.equal(filter._id, id);
    assert.equal(filter.payout_status, $set.payout_status === "Awaiting Approval" ? "Pending" : "Awaiting Approval");
    if (payout.payout_status !== filter.payout_status) return { modifiedCount: 0 };
    payout = { ...payout, ...$set };
    return { modifiedCount: 1 };
  });
  t.mock.method(Earnings, "find", (filter, _fields, options) => {
    assert.deepEqual(filter, { payout_id: id });
    assert.equal(options.session, session);
    return { select: () => ({ lean: async () => [{ provider_id: providerId, currency: "LKR", earnings_status: "Available", earnings_amount: earningsAmount }] }) };
  });
  t.mock.method(Earnings, "updateMany", async (filter, { $set }, options) => {
    assert.equal(options.session, session);
    assert.deepEqual(filter, { payout_id: id, provider_id: providerId, currency: "LKR", earnings_status: "Available" });
    assert.deepEqual($set, { payout_id: null });
    let modifiedCount = 0;
    linkedEarnings = linkedEarnings.map((earning) => {
      if (!Object.entries(filter).every(([key, value]) => earning[key] === value)) return earning;
      modifiedCount++;
      return { ...earning, ...$set };
    });
    return { modifiedCount };
  });
  t.mock.method(AuditLog, "create", async ([entry], options) => {
    assert.equal(options.session, session);
    if (failAudit) throw new Error("Audit service is unavailable");
    auditEntries.push(entry);
    return [entry];
  });

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/admin/payouts/${id}/review`;
  const decide = (body, actor) => fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(actor && { Authorization: `Bearer ${signAccessToken(actor)}` }) },
    body: JSON.stringify(body)
  });

  assert.equal((await decide({ action: "approve" })).status, 401);
  assert.equal((await decide({ action: "approve" }, customer)).status, 403);
  assert.equal((await decide({ action: "reject", reason: " " }, admin)).status, 400);
  assert.equal((await decide({ action: "approve" }, admin)).status, 409);
  assert.equal((await decide({ action: "submit_for_approval" }, admin)).status, 409);
  assert.equal(payout.payout_status, "Pending");
  assert.equal(auditEntries.length, 0);

  earningsAmount = 550;
  const excess = await decide({ action: "submit_for_approval" }, admin);
  assert.equal(excess.status, 409);
  assert.equal((await excess.json()).code, "PAYOUT_INELIGIBLE");
  assert.equal(payout.payout_status, "Pending");
  earningsAmount = 500;
  const submitted = await decide({ action: "submit_for_approval" }, admin);
  assert.equal(submitted.status, 200);
  assert.deepEqual((await submitted.json()).data, { _id: id, payout_status: "Awaiting Approval" });
  assert.equal(auditEntries[0].action, "PAYOUT_SUBMITTED_FOR_APPROVAL");
  assert.equal(auditEntries[0].previous_state.payout_status, "Pending");
  assert.equal(payout.approved_by, undefined);
  assert.equal((await decide({ action: "submit_for_approval" }, admin)).status, 409);
  assert.equal(payout.payout_status, "Awaiting Approval");

  providerStatus = "Suspended";
  const inactiveProvider = await decide({ action: "approve" }, admin);
  assert.equal(inactiveProvider.status, 409);
  assert.match((await inactiveProvider.json()).message, /active provider account/);
  assert.equal(payout.payout_status, "Awaiting Approval");
  providerStatus = "Active";
  const approved = await decide({ action: "approve" }, admin);
  assert.equal(approved.status, 200);
  assert.deepEqual((await approved.json()).data, { _id: id, payout_status: "Approved" });
  assert.equal(payout.approved_by, admin._id);
  assert.equal(auditEntries[1].action, "PAYOUT_APPROVED");
  assert.equal(auditEntries[1].actor_id, admin._id);
  assert.equal((await decide({ action: "approve" }, admin)).status, 409);
  assert.equal(auditEntries.length, 2);

  payout = { ...payout, payout_status: "Awaiting Approval", approved_by: null };
  failAudit = true;
  assert.equal((await decide({ action: "reject", reason: "Payout verification failed" }, admin)).status, 500);
  assert.equal(payout.payout_status, "Awaiting Approval");
  assert.equal(payout.failure_reason, undefined);
  assert.equal(linkedEarnings[0].payout_id, id);
  failAudit = false;
  const rejected = await decide({ action: "reject", reason: "Payout verification failed" }, admin);
  assert.equal(rejected.status, 200);
  assert.equal((await rejected.json()).data.released_earnings_count, 1);
  assert.equal(payout.payout_status, "Rejected");
  assert.equal(payout.failure_reason, "Payout verification failed");
  assert.equal(auditEntries[2].new_state.reason, "Payout verification failed");
  assert.equal(auditEntries[2].action, "PAYOUT_REJECTED");
  assert.equal(auditEntries[2].new_state.released_earnings_count, 1);
  assert.equal(linkedEarnings[0].payout_id, null);
  assert.equal(linkedEarnings[1].payout_id, id);
  assert.equal((await decide({ action: "reject", reason: "Try again" }, admin)).status, 409);
});
