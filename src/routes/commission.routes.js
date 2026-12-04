const express = require("express");
const controller = require("../controllers/commission.controller");
const validate = require("../middlewares/validate");
const { authenticate, authorize, attachProvider } = require("../middlewares/auth");
const { USER_ROLES } = require("../constants/enums");
const v = require("../validations/commission.validation");

const router = express.Router();
const adminOnly = authorize(USER_ROLES.ADMIN);
const providerOnly = [authorize(USER_ROLES.PROVIDER), attachProvider];

router.use(authenticate);

// Administrator
router.post("/calculate", adminOnly, validate(v.calculateSchema), controller.calculate);
router.get("/summary", adminOnly, validate(v.listCommissionsSchema), controller.summary);
router.get("/", adminOnly, validate(v.listCommissionsSchema), controller.listAll);
router.patch("/:id/status", adminOnly, validate(v.changeStatusSchema), controller.changeStatus);
router.post("/:id/adjust", adminOnly, validate(v.adjustSchema), controller.adjust);

// Service provider: own records only (must be declared before "/:id")
router.get("/me", ...providerOnly, validate(v.listCommissionsSchema), controller.listMine);

// Administrator, or the provider who owns the record
router.get(
  "/:id",
  authorize(USER_ROLES.ADMIN, USER_ROLES.PROVIDER),
  (req, res, next) => (req.user.role === USER_ROLES.PROVIDER ? attachProvider(req, res, next) : next()),
  validate(v.commissionIdSchema),
  controller.getOne
);

module.exports = router;
