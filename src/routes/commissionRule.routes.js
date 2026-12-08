const express = require("express");
const controller = require("../controllers/commissionRule.controller");
const validate = require("../middlewares/validate");
const { authenticate, authorize } = require("../middlewares/auth");
const { USER_ROLES } = require("../constants/enums");
const v = require("../validations/commission.validation");

const router = express.Router();

// Commission rule management is for administrators only (SRS 17.13 / 17.16).
router.use(authenticate, authorize(USER_ROLES.ADMIN));

router.post("/", validate(v.createRuleSchema), controller.createRule);
router.get("/", validate(v.listRulesSchema), controller.listRules);
router.get("/:id", validate(v.commissionIdSchema), controller.getRule);
router.patch("/:id", validate(v.updateRuleSchema), controller.updateRule);
router.patch("/:id/status", validate(v.ruleStatusSchema), controller.setRuleStatus);

module.exports = router;
