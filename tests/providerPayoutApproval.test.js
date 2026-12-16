const assert = require("node:assert/strict");
const { test } = require("node:test");
const Earnings = require("../src/models/Earnings");
const Payout = require("../src/models/Payout");
const Provider = require("../src/models/Provider");
const { getEligibility, requestPayout, getPayoutById } = require("../src/services/payoutService");
const { reviewPayout } = require("../src/services/adminProviderFinance.service");

test("provider request reserves the available balance and admin rejection releases it", async (t) => {
  const providerId = "507f1f77bcf86cd799439011";
  const payoutId = "507f1f77bcf86cd799439012";
  const provider = { account_status: "Active", destination_ref: "test-destination-1234" };
  const earnings = [
    { _id: "available", provider_id: providerId, currency: "LKR", earnings_status: "Available", earnings_amount: 1000, payout_id: null },
    { _id: "reserved", provider_id: providerId, currency: "LKR", earnings_status: "Available", earnings_amount: 500, payout_id: "previous-payout" }
  ];
  let payout;
  const session = {};
  let failReservation = false;

  t.mock.method(Payout.db, "transaction", async (work) => {
    const previousPayout = payout && { ...payout };
    const previousEarnings = structuredClone(earnings);
    try {
      return await work(session);
    } catch (error) {
      payout = previousPayout;
      earnings.splice(0, earnings.length, ...previousEarnings);
      throw error;
    }
  });
  t.mock.method(Provider, "findById", (id) => ({ lean: async () => id === providerId ? provider : null }));
  t.mock.method(Earnings, "find", (filter) => {
    const matching = earnings.filter((earning) => Object.entries(filter).every(([key, value]) =>
      key === "earnings_amount" ? earning[key] >= value.$gte : earning[key] === value
    ));
    const query = { lean: async () => structuredClone(matching), select: () => query };
    return query;
  });
  t.mock.method(Payout, "create", async ([record], options) => {
    assert.equal(options.session, session);
    payout = { ...record, _id: payoutId };
    return [{ _id: payout._id, toObject: () => ({ ...payout }) }];
  });
  t.mock.method(Payout, "findById", () => ({ lean: async () => ({ ...payout }) }));
  t.mock.method(Payout, "findOne", (filter) => ({
    lean: async () => filter._id === payout?._id && filter.provider_id === payout.provider_id ? payout : null
  }));
  t.mock.method(Payout, "updateOne", async (filter, { $set }) => {
    assert.equal(filter.payout_status, payout.payout_status);
    Object.assign(payout, $set);
    return { modifiedCount: 1 };
  });
  t.mock.method(Earnings, "updateMany", async (filter, { $set }, options) => {
    assert.equal(options.session, session);
    if (failReservation) return { modifiedCount: 0 };
    const matching = earnings.filter((earning) => Object.entries(filter).every(([key, value]) => {
      if (key === "earnings_amount") return earning[key] >= value.$gte;
      if (key === "_id") return value.$in.includes(earning[key]);
      return earning[key] === value;
    }));
    matching.forEach((earning) => Object.assign(earning, $set));
    return { modifiedCount: matching.length };
  });

  assert.equal((await getEligibility(providerId)).availableForPayout, 1000);
  delete provider.destination_ref;
  await assert.rejects(requestPayout(providerId, { payout_amount: 1000 }), { code: "PAYOUT_DESTINATION_REQUIRED" });
  assert.equal(payout, undefined);
  provider.destination_ref = "test-destination-1234";
  await assert.rejects(requestPayout(providerId, { payout_amount: 600 }), { code: "PAYOUT_BALANCE_CHANGED" });
  assert.equal(payout, undefined);
  assert.equal(earnings[0].earnings_amount, 1000);
  failReservation = true;
  await assert.rejects(requestPayout(providerId, { payout_amount: 1000 }), { code: "PAYOUT_BALANCE_CHANGED" });
  assert.equal(payout, undefined);
  assert.equal(earnings[0].payout_id, null);

  failReservation = false;
  const created = await requestPayout(providerId, { payout_amount: 1000, destination_ref: "untrusted" });
  assert.equal(created.payout_status, "Awaiting Approval");
  assert.equal(payout.destination_ref, provider.destination_ref);
  assert.ok(created.destination_ref.endsWith("1234"));
  assert.notEqual(created.destination_ref, payout.destination_ref);
  assert.equal(earnings[0].earnings_status, "Available");
  assert.equal(earnings[0].payout_id, payoutId);
  assert.equal((await getEligibility(providerId)).availableForPayout, 0);
  await assert.rejects(requestPayout(providerId, { payout_amount: 1000 }), { code: "PAYOUT_BALANCE_CHANGED" });
  assert.equal(await getPayoutById(payoutId, "another-provider"), null);

  const review = (action, reason) => reviewPayout(
    { id: payoutId, action, reason, req: { user: { _id: "admin" } } },
    { auditLogger: async () => {} }
  );
  await assert.rejects(review("submit_for_approval"), { code: "PAYOUT_STATUS_CHANGED" });
  assert.equal((await review("reject", "Destination requires verification")).released_earnings_count, 1);
  assert.equal((await getPayoutById(payoutId, providerId)).payout.failure_reason, "Destination requires verification");
  assert.equal((await getEligibility(providerId)).availableForPayout, 1000);
  assert.equal(earnings[1].payout_id, "previous-payout");

  await requestPayout(providerId, { payout_amount: 1000 });
  assert.equal((await review("approve")).payout_status, "Approved");
  assert.equal(earnings[0].earnings_status, "Available");
  assert.equal(earnings[0].payout_id, payoutId);
});
