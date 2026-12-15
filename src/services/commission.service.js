const mongoose = require("mongoose");
const Commission = require("../models/Commission");
const Payment = require("../models/Payment");
const Booking = require("../models/Booking");
const Service = require("../models/Service");
const AppError = require("../utils/AppError");
const { toCents, fromCents } = require("../utils/money");
const {
  PAYMENT_STATUSES,
  BOOKING_STATUSES,
  COMMISSION_STATUSES: STATUS
} = require("../constants/enums");
const { ADJUSTABLE_STATUSES } = require("../constants/commission");
const { findActiveRules } = require("./commissionRule.service");
const {
  pickApplicableRule,
  calculateCommission,
  getEffectiveCommissionAmount,
  canTransition
} = require("./commissionCalculator");

// ASSUMPTION (needs client confirmation, SRS 17.6): commission is only created for
// Successful payments on Completed bookings. Set COMMISSION_REQUIRE_COMPLETED_BOOKING=false
// to allow commission as soon as the payment is successful.
const requireCompletedBooking = () =>
  String(process.env.COMMISSION_REQUIRE_COMPLETED_BOOKING || "true").toLowerCase() !== "false";

/**
 * Creates the commission record for one payment.
 * Also exported so the Payment / Service Completion modules can call it directly.
 */
const calculateForPayment = async (paymentId) => {
  const payment = await Payment.findById(paymentId).lean();
  if (!payment) throw new AppError("Payment not found", 404);

  if (payment.payment_status !== PAYMENT_STATUSES.SUCCESSFUL) {
    throw new AppError(
      `Commission can only be calculated for successful payments (current status: ${payment.payment_status})`,
      422
    );
  }

  const booking = await Booking.findById(payment.booking_id).lean();
  if (!booking) throw new AppError("Booking for this payment not found", 404);

  if (payment.provider_id && String(payment.provider_id) !== String(booking.provider_id)) {
    throw new AppError("Payment provider does not match the booking provider", 422);
  }
  if (requireCompletedBooking() && booking.booking_status !== BOOKING_STATUSES.COMPLETED) {
    throw new AppError(
      `Commission can only be calculated for completed bookings (current status: ${booking.booking_status})`,
      422
    );
  }

  const existing = await Commission.findOne({ payment_id: payment._id }).lean();
  if (existing) {
    throw new AppError("Commission has already been calculated for this payment", 409, {
      commission_id: String(existing._id)
    });
  }

  const service = await Service.findById(booking.service_id).lean();
  if (!service) throw new AppError("Service for this booking not found", 404);

  const rules = await findActiveRules(payment.payment_datetime);
  const rule = pickApplicableRule(rules, service.category_id, payment.payment_datetime);
  if (!rule) {
    // SRS 17.5 / 17.17: never invent a default commission, send it for authorised review.
    throw new AppError(
      "No applicable commission rule found. The payment needs administrator review.",
      422
    );
  }

  const result = calculateCommission(payment.amount, rule);

  try {
    return await Commission.create({
      payment_id: payment._id,
      rule_id: rule._id,
      booking_id: booking._id,
      provider_id: booking.provider_id,
      gross_amount: result.gross_amount,
      commission_rate: result.commission_rate,
      commission_amount: result.commission_amount,
      commission_status: STATUS.CALCULATED,
      calculated_at: new Date()
    });
  } catch (error) {
    if (error.code === 11000) {
      throw new AppError("Commission has already been calculated for this payment", 409);
    }
    throw error;
  }
};

const getCommissionOrFail = async (id) => {
  const commission = await Commission.findById(id);
  if (!commission) throw new AppError("Commission record not found", 404);
  return commission;
};

// Updates only if the status is still what we read, so two admins cannot race each other.
const updateGuarded = async (commission, update) => {
  const updated = await Commission.findOneAndUpdate(
    { _id: commission._id, commission_status: commission.commission_status },
    { $set: update },
    { new: true, runValidators: true }
  );
  if (!updated) {
    throw new AppError("Commission was changed by someone else. Reload and try again.", 409);
  }
  return updated;
};

const changeStatus = async (id, newStatus, reason) => {
  const commission = await getCommissionOrFail(id);
  const before = commission.toObject();

  if (!canTransition(commission.commission_status, newStatus)) {
    throw new AppError(
      `Invalid status change: ${commission.commission_status} -> ${newStatus}`,
      409
    );
  }

  const update = { commission_status: newStatus };

  if (newStatus === STATUS.REVERSED) {
    if (!reason) throw new AppError("A reason is required to reverse a commission", 422);
    // A reversal removes the whole commission: original amount stays for traceability.
    update.adjustment_amount = -commission.commission_amount;
    update.adjustment_reason = reason;
  }

  const after = await updateGuarded(commission, update);
  return { before, after };
};

const adjust = async (id, adjustmentAmount, reason) => {
  const commission = await getCommissionOrFail(id);
  const before = commission.toObject();

  if (!ADJUSTABLE_STATUSES.includes(commission.commission_status)) {
    throw new AppError(
      `A ${commission.commission_status} commission cannot be adjusted`,
      409
    );
  }

  const newTotalCents = toCents(commission.commission_amount) + toCents(adjustmentAmount);
  if (newTotalCents < 0) {
    throw new AppError("Adjustment would make the commission negative", 422);
  }
  if (newTotalCents > toCents(commission.gross_amount)) {
    throw new AppError("Adjusted commission cannot exceed the gross transaction amount", 422);
  }

  const after = await updateGuarded(commission, {
    commission_status: STATUS.ADJUSTED,
    adjustment_amount: fromCents(toCents(adjustmentAmount)),
    adjustment_reason: reason
  });
  return { before, after };
};

const buildFilter = ({ status, provider_id, booking_id, payment_id, from, to }) => {
  const filter = {};
  if (status) filter.commission_status = status;
  // Cast explicitly: aggregate() does not cast strings to ObjectId like find() does.
  if (provider_id) filter.provider_id = new mongoose.Types.ObjectId(provider_id);
  if (booking_id) filter.booking_id = new mongoose.Types.ObjectId(booking_id);
  if (payment_id) filter.payment_id = new mongoose.Types.ObjectId(payment_id);
  if (from || to) {
    filter.calculated_at = {};
    if (from) filter.calculated_at.$gte = from;
    if (to) filter.calculated_at.$lte = to;
  }
  return filter;
};

const listCommissions = async (query, { skip, limit }) => {
  const filter = buildFilter(query);
  const [items, total] = await Promise.all([
    Commission.find(filter)
      .sort({ calculated_at: -1 })
      .skip(skip)
      .limit(limit)
      .populate("rule_id", "rule_name commission_type rate_or_fixed_amount effective_start effective_end")
      .lean(),
    Commission.countDocuments(filter)
  ]);

  return {
    items: items.map((item) => ({
      ...item,
      effective_commission_amount: getEffectiveCommissionAmount(item)
    })),
    total
  };
};

const getCommissionDetails = async (id) => {
  const commission = await Commission.findById(id)
    .populate("rule_id")
    .populate("payment_id", "payment_reference amount currency payment_status payment_datetime")
    .populate("booking_id", "booking_reference booking_status total_amount")
    .lean();
  if (!commission) throw new AppError("Commission record not found", 404);
  return {
    ...commission,
    effective_commission_amount: getEffectiveCommissionAmount(commission)
  };
};

/** Marketplace wide totals per status (admin monitoring, SRS 17.16). */
const getSummary = async (query) => {
  const filter = buildFilter(query);
  const rows = await Commission.aggregate([
    { $match: filter },
    {
      $group: {
        _id: "$commission_status",
        count: { $sum: 1 },
        gross_amount: { $sum: "$gross_amount" },
        commission_amount: { $sum: "$commission_amount" },
        adjustment_amount: { $sum: "$adjustment_amount" }
      }
    }
  ]);

  const by_status = rows.map((row) => ({
    status: row._id,
    count: row.count,
    gross_amount: fromCents(toCents(row.gross_amount)),
    commission_amount: fromCents(toCents(row.commission_amount)),
    adjustment_amount: fromCents(toCents(row.adjustment_amount)),
    effective_commission_amount: fromCents(
      toCents(row.commission_amount) + toCents(row.adjustment_amount)
    )
  }));

  // Cancelled and reversed commissions do not count towards the total commission earned.
  const counted = by_status.filter(
    (row) => ![STATUS.CANCELLED, STATUS.REVERSED].includes(row.status)
  );

  return {
    by_status,
    totals: {
      count: counted.reduce((sum, row) => sum + row.count, 0),
      gross_amount: fromCents(counted.reduce((sum, row) => sum + toCents(row.gross_amount), 0)),
      effective_commission_amount: fromCents(
        counted.reduce((sum, row) => sum + toCents(row.effective_commission_amount), 0)
      )
    }
  };
};

module.exports = {
  calculateForPayment,
  changeStatus,
  adjust,
  listCommissions,
  getCommissionDetails,
  getSummary,
  getEffectiveCommissionAmount
};
