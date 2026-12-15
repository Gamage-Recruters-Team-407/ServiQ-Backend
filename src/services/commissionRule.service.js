const CommissionRule = require("../models/CommissionRule");
const Commission = require("../models/Commission");
const ServiceCategory = require("../models/ServiceCategory");
const AppError = require("../utils/AppError");
const { COMMISSION_RULE_STATUSES: RULE_STATUS } = require("../constants/enums");
const {
  validateRuleShape,
  doRulesOverlap,
  haveSameScope
} = require("./commissionCalculator");

// Fields that change money. Once a rule has produced commissions they are frozen,
// so historical commissions can never be silently altered (SRS 17.3 / 17.18).
const FROZEN_WHEN_USED = [
  "category_id",
  "commission_type",
  "rate_or_fixed_amount",
  "effective_start"
];

const assertNoConflict = async (rule, excludeId = null) => {
  const query = { rule_status: RULE_STATUS.ACTIVE };
  if (excludeId) query._id = { $ne: excludeId };
  query.category_id = rule.category_id || null;

  const candidates = await CommissionRule.find(query).lean();
  const conflicts = candidates.filter(
    (other) => haveSameScope(rule, other) && doRulesOverlap(rule, other)
  );

  if (conflicts.length) {
    throw new AppError("This rule overlaps with an active rule for the same scope", 409, {
      conflicting_rule_ids: conflicts.map((c) => String(c._id))
    });
  }
};

const assertCategoryExists = async (categoryId) => {
  if (!categoryId) return;
  const exists = await ServiceCategory.exists({ _id: categoryId });
  if (!exists) throw new AppError("Service category not found", 404);
};

const createRule = async (data, userId) => {
  validateRuleShape(data);
  await assertCategoryExists(data.category_id);

  if (data.rule_status === RULE_STATUS.ACTIVE) {
    await assertNoConflict(data);
  }

  return CommissionRule.create({ ...data, created_by: userId || null });
};

const getRuleOrFail = async (id) => {
  const rule = await CommissionRule.findById(id);
  if (!rule) throw new AppError("Commission rule not found", 404);
  return rule;
};

const updateRule = async (id, changes) => {
  const rule = await getRuleOrFail(id);
  const used = await Commission.exists({ rule_id: rule._id });

  if (used) {
    const blocked = FROZEN_WHEN_USED.filter(
      (field) =>
        Object.prototype.hasOwnProperty.call(changes, field) &&
        String(changes[field] ?? "") !== String(rule[field] ?? "")
    );
    if (blocked.length) {
      throw new AppError(
        "This rule is already used by commission records. Create a new rule instead of changing: " +
          blocked.join(", "),
        409
      );
    }
  }

  const before = rule.toObject();
  const merged = { ...before, ...changes };
  validateRuleShape(merged);
  if (changes.category_id) await assertCategoryExists(changes.category_id);
  if (merged.rule_status === RULE_STATUS.ACTIVE) await assertNoConflict(merged, rule._id);

  rule.set(changes);
  await rule.save();
  return { before, after: rule };
};

const setRuleStatus = async (id, status) => {
  const rule = await getRuleOrFail(id);
  if (rule.rule_status === RULE_STATUS.ARCHIVED) {
    throw new AppError("Archived rules cannot be changed", 409);
  }

  const before = rule.toObject();

  if (status === RULE_STATUS.ACTIVE) {
    const plain = rule.toObject();
    validateRuleShape(plain);
    await assertNoConflict(plain, rule._id);
  }

  rule.rule_status = status;
  await rule.save();
  return { before, after: rule };
};

const listRules = async ({ status, category_id, skip, limit }) => {
  const filter = {};
  if (status) filter.rule_status = status;
  if (category_id) filter.category_id = category_id;

  const [items, total] = await Promise.all([
    CommissionRule.find(filter)
      .sort({ effective_start: -1, created_at: -1 })
      .skip(skip)
      .limit(limit)
      .populate("category_id", "name slug")
      .lean(),
    CommissionRule.countDocuments(filter)
  ]);
  return { items, total };
};

/** Active rules that could apply to a transaction at a point in time. */
const findActiveRules = (at) =>
  CommissionRule.find({
    rule_status: RULE_STATUS.ACTIVE,
    effective_start: { $lte: at },
    $or: [{ effective_end: null }, { effective_end: { $gte: at } }]
  }).lean();

module.exports = {
  createRule,
  getRuleOrFail,
  updateRule,
  setRuleStatus,
  listRules,
  findActiveRules
};
