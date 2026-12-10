const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
  calculateCommission,
  pickApplicableRule,
  validateRuleShape,
  doRulesOverlap,
  getEffectiveCommissionAmount,
  canTransition
} = require("../src/services/commissionCalculator");
const v = require("../src/validations/commission.validation");
const AppError = require("../src/utils/AppError");

const id = () => new mongoose.Types.ObjectId();
const rule = (over = {}) => ({
  _id: id(),
  rule_name: "Test",
  category_id: null,
  commission_type: "Percentage",
  rate_or_fixed_amount: 10,
  effective_start: new Date("2026-01-01"),
  effective_end: null,
  ...over
});

describe("Commission calculation", () => {
  it("calculates a percentage commission", () => {
    const r = calculateCommission(5000, rule({ rate_or_fixed_amount: 12.5 }));
    assert.equal(r.commission_amount, 625);
    assert.equal(r.commission_rate, 12.5);
    assert.equal(r.provider_earnings, 4375);
  });

  it("rounds to 2 decimals without floating point drift", () => {
    const r = calculateCommission(33.33, rule({ rate_or_fixed_amount: 10 }));
    assert.equal(r.commission_amount, 3.33);
    assert.equal(r.provider_earnings, 30);
    assert.equal(calculateCommission(0.1 + 0.2, rule({ rate_or_fixed_amount: 100 })).commission_amount, 0.3);
  });

  it("calculates a fixed commission and never exceeds the gross amount", () => {
    const fixed = rule({ commission_type: "Fixed", rate_or_fixed_amount: 250 });
    assert.equal(calculateCommission(2000, fixed).commission_amount, 250);
    assert.equal(calculateCommission(100, fixed).commission_amount, 100);
  });

  it("rejects bad input and unsupported models", () => {
    assert.throws(() => calculateCommission(-1, rule()), AppError);
    assert.throws(() => calculateCommission(100, rule({ rate_or_fixed_amount: 150 })), AppError);
    assert.throws(() => calculateCommission(100, rule({ commission_type: "Tiered" })), AppError);
    assert.throws(() => validateRuleShape(rule({ effective_end: new Date("2025-01-01") })), AppError);
  });
});

describe("Rule selection", () => {
  const cat = id();
  const at = new Date("2026-06-01");

  it("prefers a category rule over a global rule", () => {
    const global = rule();
    const specific = rule({ category_id: cat, rate_or_fixed_amount: 5 });
    assert.equal(pickApplicableRule([global, specific], cat, at), specific);
    assert.equal(pickApplicableRule([global, specific], id(), at), global);
  });

  it("returns null when no rule applies (no default commission)", () => {
    assert.equal(pickApplicableRule([], cat, at), null);
    assert.equal(pickApplicableRule([rule({ effective_start: new Date("2027-01-01") })], cat, at), null);
    assert.equal(pickApplicableRule([rule({ effective_end: new Date("2026-03-01") })], cat, at), null);
  });

  it("throws on two conflicting rules at the same level", () => {
    assert.throws(() => pickApplicableRule([rule(), rule()], cat, at), /Conflicting/);
  });

  it("detects overlapping date windows", () => {
    const a = rule({ effective_start: new Date("2026-01-01"), effective_end: new Date("2026-06-30") });
    const b = rule({ effective_start: new Date("2026-06-30") });
    const c = rule({ effective_start: new Date("2026-07-01") });
    assert.equal(doRulesOverlap(a, b), true);
    assert.equal(doRulesOverlap(a, c), false);
  });
});

describe("Status transitions and adjustments", () => {
  it("allows the normal lifecycle and blocks invalid jumps", () => {
    assert.equal(canTransition("Calculated", "Confirmed"), true);
    assert.equal(canTransition("Confirmed", "Applied"), true);
    assert.equal(canTransition("Pending", "Applied"), false);
    assert.equal(canTransition("Reversed", "Applied"), false);
    assert.equal(canTransition("Cancelled", "Calculated"), false);
  });

  it("computes the effective amount after adjustment", () => {
    assert.equal(getEffectiveCommissionAmount({ commission_amount: 100, adjustment_amount: -25.5 }), 74.5);
    assert.equal(getEffectiveCommissionAmount({ commission_amount: 100 }), 100);
  });
});

describe("Request validation", () => {
  it("accepts a valid rule and defaults it to Draft", () => {
    const parsed = v.createRuleSchema.body.parse({
      rule_name: "Standard 10%",
      commission_type: "Percentage",
      rate_or_fixed_amount: 10,
      effective_start: "2026-12-01"
    });
    assert.equal(parsed.rule_status, "Draft");
    assert.ok(parsed.effective_start instanceof Date);
  });

  it("rejects bad ids, empty updates and zero adjustments", () => {
    assert.equal(v.calculateSchema.body.safeParse({ payment_id: "abc" }).success, false);
    assert.equal(v.updateRuleSchema.body.safeParse({}).success, false);
    assert.equal(v.adjustSchema.body.safeParse({ adjustment_amount: 0, reason: "fix" }).success, false);
    assert.equal(v.adjustSchema.body.safeParse({ adjustment_amount: -5, reason: "refund" }).success, true);
  });
});

describe("HTTP layer (no database needed)", () => {
  let server;
  let base;

  before(async () => {
    const app = require("../src/app");
    await new Promise((resolve) => {
      server = app.listen(0, () => resolve());
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  it("keeps the health route working", async () => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
  });

  it("requires login for commission and rule routes", async () => {
    for (const path of ["/api/commissions", "/api/commissions/me", "/api/commission-rules"]) {
      const res = await fetch(base + path);
      assert.equal(res.status, 401, path);
    }
  });

  it("rejects an invalid token", async () => {
    process.env.JWT_SECRET = "test-secret";
    const res = await fetch(`${base}/api/commissions`, { headers: { Authorization: "Bearer nope" } });
    assert.equal(res.status, 401);
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await fetch(`${base}/api/nothing`);
    assert.equal(res.status, 404);
  });
});
