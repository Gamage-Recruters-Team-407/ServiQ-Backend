const ruleService = require("../services/commissionRule.service");
const { writeAudit } = require("../utils/audit");
const { getPagination, buildPageMeta } = require("../utils/pagination");

const RESOURCE = "CommissionRule";

const createRule = async (req, res) => {
  const rule = await ruleService.createRule(req.body, req.user.id);
  await writeAudit({
    req,
    action: "commission_rule.create",
    resourceType: RESOURCE,
    resourceId: rule._id,
    newState: rule.toObject()
  });
  res.status(201).json({ success: true, message: "Commission rule created", data: rule });
};

const listRules = async (req, res) => {
  const pagination = getPagination(req.valid.query);
  const { items, total } = await ruleService.listRules({
    ...req.valid.query,
    ...pagination
  });

  res.json({
    success: true,
    data: items,
    meta: buildPageMeta(pagination, total)
  });
};

const getRule = async (req, res) => {
  const rule = await ruleService.getRuleOrFail(req.params.id);
  res.json({ success: true, data: rule });
};

const updateRule = async (req, res) => {
  const { before, after } = await ruleService.updateRule(req.params.id, req.body);
  await writeAudit({
    req,
    action: "commission_rule.update",
    resourceType: RESOURCE,
    resourceId: after._id,
    previousState: before,
    newState: after.toObject()
  });
  res.json({ success: true, message: "Commission rule updated", data: after });
};


const setRuleStatus = async (req, res) => {
  const { before, after } = await ruleService.setRuleStatus(
    req.params.id,
    req.body.rule_status
  );

  await writeAudit({
    req,
    action: `commission_rule.${req.body.rule_status.toLowerCase()}`,
    resourceType: RESOURCE,
    resourceId: after._id,
    previousState: { rule_status: before.rule_status },
    newState: { rule_status: after.rule_status }
  });

  res.json({
    success: true,
    message: `Commission rule is now ${after.rule_status}`,
    data: after
  });
};


module.exports = { createRule, listRules, getRule, updateRule, setRuleStatus };
