const commissionService = require("../services/commission.service");
const AppError = require("../utils/AppError");
const { writeAudit } = require("../utils/audit");
const { getPagination, buildPageMeta } = require("../utils/pagination");
const { AUDIT_EVENT_TYPES, USER_ROLES } = require("../constants/enums");

const RESOURCE = "Commission";

const calculate = async (req, res) => {
  const commission = await commissionService.calculateForPayment(req.body.payment_id);
  await writeAudit({
    req,
    eventType: AUDIT_EVENT_TYPES.TRANSACTION,
    action: "commission.calculate",
    resourceType: RESOURCE,
    resourceId: commission._id,
    newState: commission.toObject()
  });
  res.status(201).json({ success: true, message: "Commission calculated", data: commission });
};

const listAll = async (req, res) => {
  const query = req.valid.query;
  const pagination = getPagination(query);
  const { items, total } = await commissionService.listCommissions(
    query,
    pagination
  );

  res.json({
    success: true,
    data: items,
    meta: buildPageMeta(pagination, total)
  });
};

// Providers only ever see their own commissions: provider_id is forced from the login.
const listMine = async (req, res) => {
  const query = req.valid.query;
  const pagination = getPagination(query);

  const { items, total } = await commissionService.listCommissions(
    { ...query, provider_id: String(req.provider._id) },
    pagination
  );

  res.json({
    success: true,
    data: items,
    meta: buildPageMeta(pagination, total)
  });
};
  
const getOne = async (req, res) => {
  const commission = await commissionService.getCommissionDetails(req.params.id);

  if (req.user.role === USER_ROLES.PROVIDER) {
    const ownerId = commission.provider_id ? String(commission.provider_id) : null;
    // 404 (not 403) so providers cannot probe for other people's record ids.
    if (ownerId !== String(req.provider._id)) throw new AppError("Commission record not found", 404);
  }
  res.json({ success: true, data: commission });
};

const changeStatus = async (req, res) => {
  const { before, after } = await commissionService.changeStatus(
    req.params.id,
    req.body.status,
    req.body.reason
  );
  await writeAudit({
    req,
    eventType: AUDIT_EVENT_TYPES.TRANSACTION,
    action: "commission.status_change",
    resourceType: RESOURCE,
    resourceId: after._id,
    previousState: { commission_status: before.commission_status },
    newState: { commission_status: after.commission_status, reason: req.body.reason || null }
  });
  res.json({ success: true, message: `Commission is now ${after.commission_status}`, data: after });
};

const adjust = async (req, res) => {
  const { before, after } = await commissionService.adjust(
    req.params.id,
    req.body.adjustment_amount,
    req.body.reason
  );
  await writeAudit({
    req,
    eventType: AUDIT_EVENT_TYPES.TRANSACTION,
    action: "commission.adjust",
    resourceType: RESOURCE,
    resourceId: after._id,
    previousState: {
      commission_amount: before.commission_amount,
      adjustment_amount: before.adjustment_amount,
      commission_status: before.commission_status
    },
    newState: {
      commission_amount: after.commission_amount,
      adjustment_amount: after.adjustment_amount,
      commission_status: after.commission_status,
      reason: req.body.reason
    }
  });
  res.json({ success: true, message: "Commission adjusted", data: after });
};

const summary = async (req, res) => {
  const data = await commissionService.getSummary(req.valid.query);
  res.json({ success: true, data });
};

module.exports = { calculate, listAll, listMine, getOne, changeStatus, adjust, summary };
