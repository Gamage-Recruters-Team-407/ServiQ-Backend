// Pure commission logic: no database access, so it is easy to unit test.
const AppError = require("../utils/AppError");
const { toCents, fromCents } = require("../utils/money");
const { COMMISSION_TYPES } = require("../constants/enums");
const {
  COMMISSION_STATUS_TRANSITIONS,
  SUPPORTED_COMMISSION_TYPES
} = require("../constants/commission");

const sameId = (a, b) => String(a) === String(b);

/** True when the rule is in force at the given date. */
const isRuleEffectiveAt = (rule, date) => {
  const at = new Date(date).getTime();
  const start = new Date(rule.effective_start).getTime();
  const end = rule.effective_end ? new Date(rule.effective_end).getTime() : Infinity;
  return start <= at && at <= end;
};

/** True when two rules cover overlapping dates (open ended = no end date). */
const doRulesOverlap = (a, b) => {
  const aStart = new Date(a.effective_start).getTime();
  const bStart = new Date(b.effective_start).getTime();
  const aEnd = a.effective_end ? new Date(a.effective_end).getTime() : Infinity;
  const bEnd = b.effective_end ? new Date(b.effective_end).getTime() : Infinity;
  return aStart <= bEnd && bStart <= aEnd;
};

/** Category rules target the same scope when both are global or share a category. */
const haveSameScope = (a, b) => {
  if (!a.category_id && !b.category_id) return true;
  if (!a.category_id || !b.category_id) return false;
  return sameId(a.category_id, b.category_id);
};

/**
 * Picks the one rule that applies to a service category.
 * Category specific rule wins over a global one. Two matching rules at the same
 * level is a configuration conflict, so we refuse to guess (SRS 17.17).
 * Returns null when nothing applies: no default commission is ever assumed (SRS 17.5).
 */
const pickApplicableRule = (rules, categoryId, at = new Date()) => {
  const effective = rules.filter((rule) => isRuleEffectiveAt(rule, at));

  const specific = effective.filter(
    (rule) => rule.category_id && categoryId && sameId(rule.category_id, categoryId)
  );
  const global = effective.filter((rule) => !rule.category_id);

  const tier = specific.length ? specific : global;
  if (tier.length === 0) return null;
  if (tier.length > 1) {
    throw new AppError(
      "Conflicting commission rules found for this transaction. Review the active rules.",
      409,
      { rule_ids: tier.map((rule) => String(rule._id)) }
    );
  }
  return tier[0];
};

/** Validates the shape of a rule (used on create, update and activation). */
const validateRuleShape = (rule) => {
  const problems = [];

  if (!SUPPORTED_COMMISSION_TYPES.includes(rule.commission_type)) {
    problems.push(
      `Commission type "${rule.commission_type}" is not supported yet (supported: ${SUPPORTED_COMMISSION_TYPES.join(", ")}).`
    );
  }
  if (
    rule.commission_type === COMMISSION_TYPES.PERCENTAGE &&
    (rule.rate_or_fixed_amount < 0 || rule.rate_or_fixed_amount > 100)
  ) {
    problems.push("A percentage commission rate must be between 0 and 100.");
  }
  if (rule.effective_end && new Date(rule.effective_end) < new Date(rule.effective_start)) {
    problems.push("effective_end must not be before effective_start.");
  }

  if (problems.length) {
    throw new AppError("Invalid commission rule", 422, { problems });
  }
};

/**
 * Calculates the commission for a gross amount using one rule.
 * Commission can never exceed the gross amount.
 */
const calculateCommission = (grossAmount, rule) => {
  const gross = Number(grossAmount);
  if (!Number.isFinite(gross) || gross < 0) {
    throw new AppError("Transaction amount must be a non-negative number", 422);
  }
  validateRuleShape(rule);

  const grossCents = toCents(gross);
  let commissionCents;
  let commissionRate = 0;

  if (rule.commission_type === COMMISSION_TYPES.PERCENTAGE) {
    commissionRate = rule.rate_or_fixed_amount;
    commissionCents = Math.round((grossCents * commissionRate) / 100);
  } else {
    commissionCents = toCents(rule.rate_or_fixed_amount);
  }

  commissionCents = Math.min(commissionCents, grossCents);

  return {
    gross_amount: fromCents(grossCents),
    commission_rate: commissionRate,
    commission_amount: fromCents(commissionCents),
    provider_earnings: fromCents(grossCents - commissionCents)
  };
};

/** Commission after any approved adjustment. Earnings (Dev15) should use this. */
const getEffectiveCommissionAmount = (commission) =>
  fromCents(toCents(commission.commission_amount) + toCents(commission.adjustment_amount || 0));

const canTransition = (from, to) =>
  (COMMISSION_STATUS_TRANSITIONS[from] || []).includes(to);

module.exports = {
  isRuleEffectiveAt,
  doRulesOverlap,
  haveSameScope,
  pickApplicableRule,
  validateRuleShape,
  calculateCommission,
  getEffectiveCommissionAmount,
  canTransition
};
