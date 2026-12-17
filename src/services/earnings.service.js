const mongoose = require("mongoose");
const Earnings = require("../models/Earnings");
const Commission = require("../models/Commission");
const CommissionRule = require("../models/CommissionRule");
const Payment = require("../models/Payment");
const Booking = require("../models/Booking");
const Provider = require("../models/Provider");
const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const ServiceCompletion = require("../models/ServiceCompletion");
const Dispute = require("../models/Dispute");
const Payout = require("../models/Payout");
const Customer = require("../models/Customer");
const User = require("../models/User");
const AppError = require("../utils/AppError");
const { toCents, fromCents } = require("../utils/money");
const { getPagination, buildPageMeta } = require("../utils/pagination");
const { recordAuditLog } = require("../utils/auditLogger");
const { getDefaultService, notifySafely } = require("./notification.service");
const {
  USER_ROLES,
  PAYMENT_STATUSES,
  COMMISSION_TYPES,
  COMMISSION_RULE_STATUSES,
  COMMISSION_STATUSES,
  EARNINGS_STATUSES,
  SERVICE_COMPLETION_STATUSES,
  BOOKING_STATUSES,
  DISPUTE_STATUSES,
  PAYOUT_STATUSES,
  AUDIT_EVENT_TYPES,
  AUDIT_OUTCOMES,
  NOTIFICATION_EVENT_TYPES
} = require("../constants/enums");
const {
  EARNINGS_STATUS_TRANSITIONS,
  PENDING_EARNINGS_STATUSES,
  ADJUSTABLE_EARNINGS_STATUSES
} = require("../constants/earnings");

const CLOSED_DISPUTE_STATUSES = [DISPUTE_STATUSES.RESOLVED, DISPUTE_STATUSES.CLOSED];

function toStartOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function toEndOfDay(date) {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

function resolveDateWindow({ period = "30d", from, to } = {}) {
  const now = new Date();
  if (from && to && new Date(from) > new Date(to)) {
    throw new AppError("Start date cannot be after end date.", 400, "INVALID_DATE_RANGE");
  }

  if (from || to || period === "custom") {
    return {
      period: "custom",
      from: from ? toStartOfDay(from) : null,
      to: to ? toEndOfDay(to) : toEndOfDay(now)
    };
  }

  if (period === "7d") {
    const start = toStartOfDay(now);
    start.setDate(start.getDate() - 6);
    return { period: "7d", from: start, to: toEndOfDay(now) };
  }

  if (period === "30d") {
    const start = toStartOfDay(now);
    start.setDate(start.getDate() - 29);
    return { period: "30d", from: start, to: toEndOfDay(now) };
  }

  if (period === "month") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return { period: "month", from: start, to: toEndOfDay(now) };
  }

  if (period === "year") {
    const start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
    return { period: "year", from: start, to: toEndOfDay(now) };
  }

  return { period: "all", from: null, to: null };
}

function computeCommissionCents(grossAmount, rule) {
  const grossCents = toCents(grossAmount);
  if (grossCents < 0) {
    throw new AppError("Transaction amount cannot be negative.", 400, "INVALID_AMOUNT");
  }
  if (!rule) {
    throw new AppError(
      "No active commission rule applies to this transaction.",
      422,
      "COMMISSION_RULE_NOT_FOUND"
    );
  }

  if (rule.commission_type === COMMISSION_TYPES.PERCENTAGE) {
    if (rule.rate_or_fixed_amount < 0 || rule.rate_or_fixed_amount > 100) {
      throw new AppError("Invalid percentage commission rate.", 422, "INVALID_COMMISSION_RULE");
    }
    return Math.round((grossCents * Number(rule.rate_or_fixed_amount)) / 100);
  }

  if (rule.commission_type === COMMISSION_TYPES.FIXED) {
    const fixedCents = toCents(rule.rate_or_fixed_amount);
    return Math.min(Math.max(fixedCents, 0), grossCents);
  }

  throw new AppError(
    `Unsupported commission model: ${rule.commission_type}.`,
    422,
    "UNSUPPORTED_COMMISSION_TYPE"
  );
}

function buildEarningsReference(id) {
  const hex = String(id || "").slice(-6).toUpperCase();
  return hex ? `ERN-${hex}` : "ERN-000000";
}

function escapeCsvCell(value) {
  let str = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function createEarningsService({
  EarningsModel = Earnings,
  CommissionModel = Commission,
  CommissionRuleModel = CommissionRule,
  PaymentModel = Payment,
  BookingModel = Booking,
  ProviderModel = Provider,
  ServiceModel = Service,
  ServiceCategoryModel = ServiceCategory,
  ServiceCompletionModel = ServiceCompletion,
  DisputeModel = Dispute,
  PayoutModel = Payout,
  CustomerModel = Customer,
  UserModel = User,
  auditLogger = recordAuditLog,
  notificationService = getDefaultService()
} = {}) {
  async function notifyEarningsUpdate(recipientId, earning, title, message) {
    await notifySafely(async () => ({
      recipientId: typeof recipientId === "function" ? await recipientId() : recipientId,
      eventType: NOTIFICATION_EVENT_TYPES.EARNINGS_UPDATE,
      relatedRecordId: String(earning._id),
      title,
      message
    }), "earnings", notificationService);
  }

  async function resolveProviderForRequest(providerIdParam, user) {
    if (!user) {
      throw new AppError("Authentication required.", 401, "UNAUTHENTICATED");
    }

    const userId = user._id || user.id;
    const role = user.user_role || user.role;

    if (role === USER_ROLES.ADMIN) {
      if (!providerIdParam || providerIdParam === "me") {
        const adminProvider = await ProviderModel.findOne({ user_id: userId });
        if (!adminProvider) {
          throw new AppError("Specify a valid provider identifier.", 400, "PROVIDER_ID_REQUIRED");
        }
        return adminProvider;
      }
      const provider = await ProviderModel.findById(providerIdParam);
      if (!provider) {
        throw new AppError("Service provider not found.", 404, "PROVIDER_NOT_FOUND");
      }
      return provider;
    }

    if (role !== USER_ROLES.PROVIDER) {
      throw new AppError(
        "You do not have permission to access provider earnings.",
        403,
        "FORBIDDEN"
      );
    }

    const ownProvider = await ProviderModel.findOne({ user_id: userId });
    if (!ownProvider) {
      throw new AppError("Provider profile not found for this account.", 404, "PROVIDER_NOT_FOUND");
    }

    if (
      providerIdParam &&
      providerIdParam !== "me" &&
      String(ownProvider._id) !== String(providerIdParam)
    ) {
      throw new AppError(
        "You do not have permission to access another provider's earnings.",
        403,
        "FORBIDDEN"
      );
    }

    return ownProvider;
  }

  async function findApplicableCommissionRule(categoryId, txnDate = new Date()) {
    const dateFilter = {
      rule_status: COMMISSION_RULE_STATUSES.ACTIVE,
      effective_start: { $lte: txnDate },
      $or: [{ effective_end: null }, { effective_end: { $gte: txnDate } }]
    };

    if (categoryId) {
      const categoryRule = await CommissionRuleModel.findOne({
        ...dateFilter,
        category_id: categoryId
      }).sort({ effective_start: -1, created_at: -1 });
      if (categoryRule) return categoryRule;
    }

    return CommissionRuleModel.findOne({
      ...dateFilter,
      category_id: null
    }).sort({ effective_start: -1, created_at: -1 });
  }

  async function determineInitialEarningsStatus({ booking, payment }) {
    const activeDispute = await DisputeModel.findOne({
      booking_id: booking._id,
      dispute_status: { $nin: CLOSED_DISPUTE_STATUSES }
    }).select("_id dispute_status");

    if (activeDispute) {
      return EARNINGS_STATUSES.ON_HOLD;
    }

    const completion = await ServiceCompletionModel.findOne({
      booking_id: booking._id
    }).select("current_status");

    const isCompleted =
      completion?.current_status === SERVICE_COMPLETION_STATUSES.COMPLETED ||
      booking.booking_status === BOOKING_STATUSES.COMPLETED;

    if (isCompleted && payment.payment_status === PAYMENT_STATUSES.SUCCESSFUL) {
      return EARNINGS_STATUSES.AVAILABLE;
    }

    return EARNINGS_STATUSES.CALCULATED;
  }

  async function hydrateEarningsDocs(earningsDocs = []) {
    if (!earningsDocs.length) return [];

    const bookingIds = [...new Set(earningsDocs.map((e) => String(e.booking_id)).filter(Boolean))];
    const paymentIds = [...new Set(earningsDocs.map((e) => String(e.payment_id)).filter(Boolean))];
    const commissionIds = [
      ...new Set(earningsDocs.map((e) => String(e.commission_id)).filter(Boolean))
    ];
    const payoutIds = [
      ...new Set(earningsDocs.map((e) => (e.payout_id ? String(e.payout_id) : null)).filter(Boolean))
    ];
    const providerIds = [
      ...new Set(earningsDocs.map((e) => String(e.provider_id)).filter(Boolean))
    ];

    const [bookings, payments, commissions, payouts, completions, disputes, providers] =
      await Promise.all([
        BookingModel.find({ _id: { $in: bookingIds } }).lean(),
        PaymentModel.find({ _id: { $in: paymentIds } }).lean(),
        CommissionModel.find({ _id: { $in: commissionIds } }).lean(),
        payoutIds.length ? PayoutModel.find({ _id: { $in: payoutIds } }).lean() : [],
        ServiceCompletionModel.find({ booking_id: { $in: bookingIds } }).lean(),
        DisputeModel.find({ booking_id: { $in: bookingIds } }).lean(),
        ProviderModel.find({ _id: { $in: providerIds } }).lean()
      ]);

    const serviceIds = [...new Set(bookings.map((b) => String(b.service_id)).filter(Boolean))];
    const customerIds = [...new Set(bookings.map((b) => String(b.customer_id)).filter(Boolean))];
    const ruleIds = [...new Set(commissions.map((c) => String(c.rule_id)).filter(Boolean))];
    const providerUserIds = [...new Set(providers.map((p) => String(p.user_id)).filter(Boolean))];

    const [services, customers, rules, providerUsers] = await Promise.all([
      serviceIds.length ? ServiceModel.find({ _id: { $in: serviceIds } }).lean() : [],
      customerIds.length ? CustomerModel.find({ _id: { $in: customerIds } }).lean() : [],
      ruleIds.length ? CommissionRuleModel.find({ _id: { $in: ruleIds } }).lean() : [],
      providerUserIds.length
        ? UserModel.find({ _id: { $in: providerUserIds } }).select("first_name last_name email").lean()
        : []
    ]);

    const categoryIds = [...new Set(services.map((s) => String(s.category_id)).filter(Boolean))];
    const customerUserIds = [
      ...new Set(customers.map((c) => String(c.user_id)).filter(Boolean))
    ];

    const [categories, customerUsers] = await Promise.all([
      categoryIds.length ? ServiceCategoryModel.find({ _id: { $in: categoryIds } }).lean() : [],
      customerUserIds.length
        ? UserModel.find({ _id: { $in: customerUserIds } }).select("first_name last_name").lean()
        : []
    ]);

    const byId = (arr) => new Map(arr.map((item) => [String(item._id), item]));
    const bookingMap = byId(bookings);
    const paymentMap = byId(payments);
    const commissionMap = byId(commissions);
    const payoutMap = byId(payouts);
    const serviceMap = byId(services);
    const categoryMap = byId(categories);
    const customerMap = byId(customers);
    const customerUserMap = byId(customerUsers);
    const ruleMap = byId(rules);
    const providerMap = byId(providers);
    const providerUserMap = byId(providerUsers);
    const completionByBooking = new Map(completions.map((c) => [String(c.booking_id), c]));
    const disputesByBooking = new Map();
    for (const d of disputes) {
      const k = String(d.booking_id);
      if (!disputesByBooking.has(k)) disputesByBooking.set(k, []);
      disputesByBooking.get(k).push(d);
    }

    return earningsDocs.map((doc) => {
      const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
      const booking = bookingMap.get(String(plain.booking_id)) || null;
      const payment = paymentMap.get(String(plain.payment_id)) || null;
      const commission = commissionMap.get(String(plain.commission_id)) || null;
      const payout = plain.payout_id ? payoutMap.get(String(plain.payout_id)) || null : null;
      const service = booking ? serviceMap.get(String(booking.service_id)) || null : null;
      const category = service ? categoryMap.get(String(service.category_id)) || null : null;
      const customer = booking ? customerMap.get(String(booking.customer_id)) || null : null;
      const customerUser = customer ? customerUserMap.get(String(customer.user_id)) || null : null;
      const rule = commission ? ruleMap.get(String(commission.rule_id)) || null : null;
      const provider = providerMap.get(String(plain.provider_id)) || null;
      const providerUser = provider ? providerUserMap.get(String(provider.user_id)) || null : null;
      const completion = booking ? completionByBooking.get(String(booking._id)) || null : null;
      const bookingDisputes = booking ? disputesByBooking.get(String(booking._id)) || [] : [];
      const activeDispute = bookingDisputes.find(
        (d) => !CLOSED_DISPUTE_STATUSES.includes(d.dispute_status)
      );

      const customerName = customerUser
        ? `${customerUser.first_name || ""} ${customerUser.last_name || ""}`.trim()
        : customer?.profile_details
          ? `${customer.profile_details.first_name || ""} ${customer.profile_details.last_name || ""}`.trim()
          : null;

      const providerName = provider?.business_information?.business_name
        ? provider.business_information.business_name
        : providerUser
          ? `${providerUser.first_name || ""} ${providerUser.last_name || ""}`.trim()
          : null;

      const effectiveRate =
        commission?.commission_rate ??
        (plain.transaction_amount > 0
          ? Number(((plain.commission_amount / plain.transaction_amount) * 100).toFixed(2))
          : 0);

      return {
        id: String(plain._id),
        _id: String(plain._id),
        earnings_reference: buildEarningsReference(plain._id),
        provider_id: String(plain.provider_id),
        provider_name: providerName,
        booking_id: String(plain.booking_id),
        booking_reference: booking?.booking_reference || null,
        booking_status: booking?.booking_status || null,
        booking_date: booking?.requested_at || booking?.created_at || null,
        service_location: booking?.service_location
          ? {
              city: booking.service_location.city || null,
              state: booking.service_location.state || null
            }
          : null,
        service_id: service ? String(service._id) : null,
        service_name: service?.name || "Marketplace Service",
        category_name: category?.name || null,
        pricing_type: service?.price?.pricing_type || null,
        customer_name: customerName || "Customer",
        payment_id: String(plain.payment_id),
        payment_reference: payment?.payment_reference || null,
        payment_method: payment?.payment_method || null,
        payment_status: payment?.payment_status || null,
        payment_datetime: payment?.payment_datetime || null,
        external_txn_ref: payment?.external_txn_ref || null,
        commission_id: String(plain.commission_id),
        commission_rule_id: rule ? String(rule._id) : commission?.rule_id ? String(commission.rule_id) : null,
        commission_rule_name: rule?.rule_name || null,
        commission_type: rule?.commission_type || COMMISSION_TYPES.PERCENTAGE,
        commission_rate: effectiveRate,
        commission_status: commission?.commission_status || null,
        transaction_amount: Number(plain.transaction_amount || 0),
        commission_amount: Number(plain.commission_amount || 0),
        adjustment_amount: Number(plain.adjustment_amount || 0),
        adjustment_reason: plain.adjustment_reason || null,
        earnings_amount: Number(plain.earnings_amount || 0),
        currency: plain.currency || "LKR",
        earnings_status: plain.earnings_status,
        is_payout_eligible:
          plain.earnings_status === EARNINGS_STATUSES.AVAILABLE && !plain.payout_id,
        payout_id: plain.payout_id ? String(plain.payout_id) : null,
        payout_reference: payout?.payout_reference || null,
        payout_status: payout?.payout_status || null,
        payout_method: payout?.payout_method || null,
        payout_completed_at: payout?.completed_at || null,
        completion_status: completion?.current_status || null,
        completion_datetime: completion?.completion_datetime || null,
        has_active_dispute: Boolean(activeDispute),
        active_dispute_reference: activeDispute?.dispute_reference || null,
        calculated_at: plain.calculated_at || plain.created_at,
        created_at: plain.created_at,
        updated_at: plain.updated_at
      };
    });
  }

  async function calculateEarningsForPayment(paymentId, actor = null) {
    if (!mongoose.Types.ObjectId.isValid(String(paymentId))) {
      throw new AppError("Invalid payment identifier.", 400, "INVALID_PAYMENT_ID");
    }

    const existing = await EarningsModel.findOne({ payment_id: paymentId });
    if (existing) {
      const [hydrated] = await hydrateEarningsDocs([existing]);
      return { earnings: hydrated, already_exists: true };
    }

    const payment = await PaymentModel.findById(paymentId);
    if (!payment) {
      throw new AppError("Payment transaction not found.", 404, "PAYMENT_NOT_FOUND");
    }

    if (payment.payment_status !== PAYMENT_STATUSES.SUCCESSFUL) {
      throw new AppError(
        `Cannot calculate earnings for payment with status "${payment.payment_status}". Only successful payments are eligible.`,
        409,
        "PAYMENT_NOT_ELIGIBLE"
      );
    }

    const booking = await BookingModel.findById(payment.booking_id);
    if (!booking) {
      throw new AppError("Associated booking record not found.", 404, "BOOKING_NOT_FOUND");
    }

    const resolvedProviderId = payment.provider_id || booking.provider_id;
    const provider = await ProviderModel.findById(resolvedProviderId);
    if (!provider) {
      throw new AppError("Associated service provider not found.", 404, "PROVIDER_NOT_FOUND");
    }

    const service = await ServiceModel.findById(booking.service_id);
    const grossCents = toCents(payment.amount);
    if (!Number.isFinite(grossCents) || grossCents < 0) {
      throw new AppError("Invalid payment transaction amount.", 400, "INVALID_AMOUNT");
    }

    let commission = await CommissionModel.findOne({ payment_id: payment._id });
    if (commission) {
      if (
        [COMMISSION_STATUSES.REVERSED, COMMISSION_STATUSES.CANCELLED].includes(
          commission.commission_status
        )
      ) {
        throw new AppError(
          `Cannot generate earnings from a ${commission.commission_status.toLowerCase()} commission record.`,
          409,
          "COMMISSION_NOT_ELIGIBLE"
        );
      }
    } else {
      const txnDate = payment.payment_datetime || payment.created_at || new Date();
      const rule = await findApplicableCommissionRule(service?.category_id || null, txnDate);
      const commissionCents = computeCommissionCents(payment.amount, rule);
      const ratePct =
        rule.commission_type === COMMISSION_TYPES.PERCENTAGE
          ? Number(rule.rate_or_fixed_amount)
          : grossCents > 0
            ? Number(((commissionCents / grossCents) * 100).toFixed(2))
            : 0;

      commission = await CommissionModel.create({
        payment_id: payment._id,
        rule_id: rule._id,
        booking_id: booking._id,
        provider_id: provider._id,
        gross_amount: fromCents(grossCents),
        commission_rate: ratePct,
        commission_amount: fromCents(commissionCents),
        commission_status: COMMISSION_STATUSES.CALCULATED,
        calculated_at: new Date()
      });
    }

    const existingByCommission = await EarningsModel.findOne({ commission_id: commission._id });
    if (existingByCommission) {
      const [hydrated] = await hydrateEarningsDocs([existingByCommission]);
      return { earnings: hydrated, already_exists: true };
    }

    const effectiveCommissionCents = Math.max(
      0,
      toCents(commission.commission_amount) + toCents(commission.adjustment_amount || 0)
    );
    const netEarningsCents = grossCents - effectiveCommissionCents;
    if (netEarningsCents < 0) {
      throw new AppError(
        "Calculated commission exceeds transaction amount.",
        422,
        "INVALID_EARNINGS_CALCULATION"
      );
    }

    const initialStatus = await determineInitialEarningsStatus({ booking, payment });

    let created;
    try {
      created = await EarningsModel.create({
        provider_id: provider._id,
        booking_id: booking._id,
        payment_id: payment._id,
        commission_id: commission._id,
        transaction_amount: fromCents(grossCents),
        commission_amount: fromCents(effectiveCommissionCents),
        earnings_amount: fromCents(netEarningsCents),
        currency: payment.currency || booking.currency || "LKR",
        adjustment_amount: 0,
        adjustment_reason: null,
        earnings_status: initialStatus,
        calculated_at: payment.payment_datetime || new Date()
      });
    } catch (err) {
      if (err?.code === 11000) {
        const raceExisting = await EarningsModel.findOne({ payment_id: payment._id });
        if (raceExisting) {
          const [hydrated] = await hydrateEarningsDocs([raceExisting]);
          return { earnings: hydrated, already_exists: true };
        }
      }
      throw err;
    }

    if (actor) {
      await auditLogger({
        actorId: actor._id || actor.id || null,
        actorRole: actor.user_role || actor.role || null,
        eventType: AUDIT_EVENT_TYPES.TRANSACTION,
        action: "CALCULATE_PROVIDER_EARNINGS",
        resourceType: "Earnings",
        resourceId: String(created._id),
        newState: {
          provider_id: String(provider._id),
          payment_id: String(payment._id),
          transaction_amount: created.transaction_amount,
          commission_amount: created.commission_amount,
          earnings_amount: created.earnings_amount,
          earnings_status: created.earnings_status
        },
        outcome: AUDIT_OUTCOMES.SUCCESS
      }).catch(() => {});
    }

    await notifyEarningsUpdate(
      provider.user_id,
      created,
      "Earnings recorded",
      "New earnings were recorded from a successful payment."
    );

    const [hydrated] = await hydrateEarningsDocs([created]);
    return { earnings: hydrated, already_exists: false };
  }

  /**
   * Ensures any successful payments for this provider that don't yet have an Earnings record
   * are calculated (when an active commission rule exists) and keeps completion/dispute statuses synced.
   */
  async function syncProviderEarnings(providerId) {
    if (!providerId) return { created: 0, updated: 0, skipped: 0 };

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    // 1. Find successful payments belonging to this provider (direct or via booking)
    const providerBookings = await BookingModel.find({ provider_id: providerId })
      .select("_id booking_status")
      .lean();
    const providerBookingIds = providerBookings.map((b) => b._id);

    const successfulPayments = await PaymentModel.find({
      payment_status: PAYMENT_STATUSES.SUCCESSFUL,
      $or: [
        { provider_id: providerId },
        ...(providerBookingIds.length ? [{ booking_id: { $in: providerBookingIds } }] : [])
      ]
    })
      .select("_id")
      .lean();

    if (successfulPayments.length) {
      const existingEarnings = await EarningsModel.find({
        payment_id: { $in: successfulPayments.map((p) => p._id) }
      })
        .select("payment_id")
        .lean();
      const recordedPaymentIds = new Set(existingEarnings.map((e) => String(e.payment_id)));

      for (const p of successfulPayments) {
        if (recordedPaymentIds.has(String(p._id))) continue;
        try {
          const res = await calculateEarningsForPayment(p._id);
          if (!res.already_exists) createdCount += 1;
        } catch {
          skippedCount += 1;
        }
      }
    }

    // 2. Re-evaluate Calculated/Confirmed/On Hold earnings when completion/dispute state changes
    const candidateEarnings = await EarningsModel.find({
      provider_id: providerId,
      earnings_status: {
        $in: [
          EARNINGS_STATUSES.PENDING,
          EARNINGS_STATUSES.CALCULATED,
          EARNINGS_STATUSES.CONFIRMED,
          EARNINGS_STATUSES.ON_HOLD
        ]
      }
    });

    if (candidateEarnings.length) {
      const bookingIds = [...new Set(candidateEarnings.map((e) => e.booking_id))];
      const [bookings, completions, openDisputes] = await Promise.all([
        BookingModel.find({ _id: { $in: bookingIds } }).select("_id booking_status").lean(),
        ServiceCompletionModel.find({ booking_id: { $in: bookingIds } })
          .select("booking_id current_status")
          .lean(),
        DisputeModel.find({
          booking_id: { $in: bookingIds },
          dispute_status: { $nin: CLOSED_DISPUTE_STATUSES }
        })
          .select("booking_id")
          .lean()
      ]);

      const bookingMap = new Map(bookings.map((b) => [String(b._id), b]));
      const completionMap = new Map(completions.map((c) => [String(c.booking_id), c]));
      const openDisputeSet = new Set(openDisputes.map((d) => String(d.booking_id)));

      for (const earning of candidateEarnings) {
        const bKey = String(earning.booking_id);
        const hasOpenDispute = openDisputeSet.has(bKey);
        const booking = bookingMap.get(bKey);
        const completion = completionMap.get(bKey);
        const isCompleted =
          completion?.current_status === SERVICE_COMPLETION_STATUSES.COMPLETED ||
          booking?.booking_status === BOOKING_STATUSES.COMPLETED;

        let targetStatus = earning.earnings_status;
        if (hasOpenDispute) {
          targetStatus = EARNINGS_STATUSES.ON_HOLD;
        } else if (isCompleted) {
          targetStatus = EARNINGS_STATUSES.AVAILABLE;
        } else if (earning.earnings_status === EARNINGS_STATUSES.ON_HOLD) {
          targetStatus = EARNINGS_STATUSES.CALCULATED;
        }

        if (targetStatus !== earning.earnings_status) {
          earning.earnings_status = targetStatus;
          await earning.save();
          await notifySafely(async () => {
            const provider = await ProviderModel.findById(providerId);
            return {
              recipientId: provider?.user_id,
              eventType: NOTIFICATION_EVENT_TYPES.EARNINGS_UPDATE,
              relatedRecordId: String(earning._id),
              title: "Earnings status updated",
              message: `Your earnings status is now ${targetStatus}.`
            };
          }, "earnings", notificationService);
          updatedCount += 1;
        }
      }
    }

    return { created: createdCount, updated: updatedCount, skipped: skippedCount };
  }

  function buildChartSeries(records = [], windowInfo) {
    const now = new Date();
    const start = windowInfo.from
      ? toStartOfDay(windowInfo.from)
      : records.length
        ? toStartOfDay(
            records.reduce(
              (min, r) => {
                const dt = new Date(r.calculated_at || r.created_at);
                return dt < min ? dt : min;
              },
              new Date(records[0].calculated_at || records[0].created_at)
            )
          )
        : toStartOfDay(new Date(now.getFullYear(), now.getMonth(), 1));
    const end = windowInfo.to ? toEndOfDay(windowInfo.to) : toEndOfDay(now);

    const diffDays = Math.max(1, Math.ceil((end - start) / (1000 * 60 * 60 * 24)));
    const useMonthly = diffDays > 62 || windowInfo.period === "year" || windowInfo.period === "all";

    const buckets = new Map();

    if (!useMonthly) {
      const cursor = new Date(start);
      while (cursor <= end) {
        const key = cursor.toISOString().slice(0, 10);
        const label = cursor.toLocaleDateString("en-US", { month: "short", day: "numeric" });
        buckets.set(key, {
          key,
          label,
          net_cents: 0,
          gross_cents: 0,
          commission_cents: 0,
          count: 0
        });
        cursor.setDate(cursor.getDate() + 1);
      }

      for (const r of records) {
        if (r.earnings_status === EARNINGS_STATUSES.REVERSED) continue;
        const dt = new Date(r.calculated_at || r.created_at);
        const key = dt.toISOString().slice(0, 10);
        if (!buckets.has(key)) {
          buckets.set(key, {
            key,
            label: dt.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
            net_cents: 0,
            gross_cents: 0,
            commission_cents: 0,
            count: 0
          });
        }
        const b = buckets.get(key);
        b.net_cents += toCents(r.earnings_amount);
        b.gross_cents += toCents(r.transaction_amount);
        b.commission_cents += toCents(r.commission_amount);
        b.count += 1;
      }
    } else {
      const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
      const endMonth = new Date(end.getFullYear(), end.getMonth(), 1);
      while (cursor <= endMonth) {
        const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
        const label = cursor.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
        buckets.set(key, {
          key,
          label,
          net_cents: 0,
          gross_cents: 0,
          commission_cents: 0,
          count: 0
        });
        cursor.setMonth(cursor.getMonth() + 1);
      }

      for (const r of records) {
        if (r.earnings_status === EARNINGS_STATUSES.REVERSED) continue;
        const dt = new Date(r.calculated_at || r.created_at);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
        if (!buckets.has(key)) {
          buckets.set(key, {
            key,
            label: dt.toLocaleDateString("en-US", { month: "short", year: "2-digit" }),
            net_cents: 0,
            gross_cents: 0,
            commission_cents: 0,
            count: 0
          });
        }
        const b = buckets.get(key);
        b.net_cents += toCents(r.earnings_amount);
        b.gross_cents += toCents(r.transaction_amount);
        b.commission_cents += toCents(r.commission_amount);
        b.count += 1;
      }
    }

    return Array.from(buckets.values())
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((b) => ({
        date: b.key,
        label: b.label,
        net_earnings: fromCents(b.net_cents),
        gross_amount: fromCents(b.gross_cents),
        commission_amount: fromCents(b.commission_cents),
        count: b.count
      }));
  }

  async function getProviderEarningsSummary(providerIdParam, user, query = {}) {
    const provider = await resolveProviderForRequest(providerIdParam, user);
    await syncProviderEarnings(provider._id);

    const windowInfo = resolveDateWindow(query);

    const allEarnings = await EarningsModel.find({ provider_id: provider._id })
      .sort({ calculated_at: -1, created_at: -1 })
      .lean();

    let totalNetCents = 0;
    let totalGrossCents = 0;
    let totalCommissionCents = 0;
    let totalAdjustmentCents = 0;
    let availableCents = 0;
    let pendingCents = 0;
    let onHoldCents = 0;
    let paidOutCents = 0;
    let currency = "LKR";
    const statusCounts = {};

    for (const item of allEarnings) {
      currency = item.currency || currency;
      statusCounts[item.earnings_status] = (statusCounts[item.earnings_status] || 0) + 1;

      if (item.earnings_status !== EARNINGS_STATUSES.REVERSED) {
        totalNetCents += toCents(item.earnings_amount);
        totalGrossCents += toCents(item.transaction_amount);
        totalCommissionCents += toCents(item.commission_amount);
        totalAdjustmentCents += toCents(item.adjustment_amount || 0);
      }

      if (item.earnings_status === EARNINGS_STATUSES.AVAILABLE && !item.payout_id) {
        availableCents += toCents(item.earnings_amount);
      } else if (PENDING_EARNINGS_STATUSES.includes(item.earnings_status)) {
        pendingCents += toCents(item.earnings_amount);
      } else if (item.earnings_status === EARNINGS_STATUSES.ON_HOLD) {
        onHoldCents += toCents(item.earnings_amount);
      } else if (item.earnings_status === EARNINGS_STATUSES.PAID_OUT) {
        paidOutCents += toCents(item.earnings_amount);
      }
    }

    const periodEarnings = allEarnings.filter((item) => {
      const dt = new Date(item.calculated_at || item.created_at);
      if (windowInfo.from && dt < windowInfo.from) return false;
      if (windowInfo.to && dt > windowInfo.to) return false;
      return true;
    });

    let periodGrossCents = 0;
    let periodCommissionCents = 0;
    let periodNetCents = 0;
    let periodCount = 0;

    for (const item of periodEarnings) {
      if (item.earnings_status === EARNINGS_STATUSES.REVERSED) continue;
      periodGrossCents += toCents(item.transaction_amount);
      periodCommissionCents += toCents(item.commission_amount);
      periodNetCents += toCents(item.earnings_amount);
      periodCount += 1;
    }

    const effectiveCommissionRate =
      periodGrossCents > 0
        ? Number(((periodCommissionCents / periodGrossCents) * 100).toFixed(2))
        : totalGrossCents > 0
          ? Number(((totalCommissionCents / totalGrossCents) * 100).toFixed(2))
          : 0;

    const recentSource = (periodEarnings.length ? periodEarnings : allEarnings).slice(0, 5);
    const recentTransactions = await hydrateEarningsDocs(recentSource);
    const chartSeries = buildChartSeries(periodEarnings, windowInfo);

    return {
      provider_id: String(provider._id),
      currency,
      period: {
        key: windowInfo.period,
        from: windowInfo.from,
        to: windowInfo.to
      },
      lifetime: {
        total_earnings: fromCents(totalNetCents),
        gross_earnings: fromCents(totalGrossCents),
        total_commission: fromCents(totalCommissionCents),
        total_adjustments: fromCents(totalAdjustmentCents),
        available_balance: fromCents(availableCents),
        pending_earnings: fromCents(pendingCents),
        on_hold_earnings: fromCents(onHoldCents),
        paid_out_total: fromCents(paidOutCents),
        total_transactions: allEarnings.length,
        status_counts: statusCounts
      },
      period_summary: {
        gross_amount: fromCents(periodGrossCents),
        commission_amount: fromCents(periodCommissionCents),
        net_earnings: fromCents(periodNetCents),
        transaction_count: periodCount,
        effective_commission_rate: effectiveCommissionRate
      },
      chart_series: chartSeries,
      recent_transactions: recentTransactions
    };
  }

  async function buildEarningsFilter({ providerId = null, query = {} }) {
    const filter = {};
    if (providerId) {
      filter.provider_id = providerId;
    }
    if (query.status) {
      filter.earnings_status = query.status;
    }

    if (query.period || query.from || query.to) {
      const windowInfo = resolveDateWindow({
        period: query.period || "custom",
        from: query.from,
        to: query.to
      });
      if (windowInfo.from || windowInfo.to) {
        filter.calculated_at = {};
        if (windowInfo.from) filter.calculated_at.$gte = windowInfo.from;
        if (windowInfo.to) filter.calculated_at.$lte = windowInfo.to;
      }
    }

    if (query.search) {
      const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, "i");

      const [matchingBookings, matchingPayments, matchingServices] = await Promise.all([
        BookingModel.find({ booking_reference: regex }).select("_id").lean(),
        PaymentModel.find({ payment_reference: regex }).select("_id").lean(),
        ServiceModel.find({ name: regex }).select("_id").lean()
      ]);

      const serviceBookingIds = matchingServices.length
        ? (
            await BookingModel.find({
              service_id: { $in: matchingServices.map((s) => s._id) }
            })
              .select("_id")
              .lean()
          ).map((b) => b._id)
        : [];

      const bookingIdPool = [
        ...matchingBookings.map((b) => b._id),
        ...serviceBookingIds
      ];
      const paymentIdPool = matchingPayments.map((p) => p._id);

      const orClauses = [];
      if (bookingIdPool.length) orClauses.push({ booking_id: { $in: bookingIdPool } });
      if (paymentIdPool.length) orClauses.push({ payment_id: { $in: paymentIdPool } });
      if (mongoose.Types.ObjectId.isValid(query.search)) {
        orClauses.push({ _id: new mongoose.Types.ObjectId(query.search) });
      }

      if (!orClauses.length) {
        return { impossible: true, filter };
      }
      filter.$or = orClauses;
    }

    return { impossible: false, filter };
  }

  async function listProviderEarnings(providerIdParam, user, query = {}) {
    const provider = await resolveProviderForRequest(providerIdParam, user);
    await syncProviderEarnings(provider._id);

    const pagination = getPagination(query);
    const sortBy = query.sortBy || "calculated_at";
    const sortOrder = query.sortOrder === "asc" ? 1 : -1;

    const { impossible, filter } = await buildEarningsFilter({
      providerId: provider._id,
      query
    });

    if (impossible) {
      return {
        items: [],
        meta: buildPageMeta(pagination, 0),
        totals: {
          gross_amount: 0,
          commission_amount: 0,
          adjustment_amount: 0,
          net_earnings: 0,
          count: 0,
          currency: "LKR"
        }
      };
    }

    const [docs, total, allFiltered] = await Promise.all([
      EarningsModel.find(filter)
        .sort({ [sortBy]: sortOrder, _id: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
      EarningsModel.countDocuments(filter),
      EarningsModel.find(filter)
        .select("transaction_amount commission_amount adjustment_amount earnings_amount earnings_status currency")
        .lean()
    ]);

    let grossCents = 0;
    let commCents = 0;
    let adjCents = 0;
    let netCents = 0;
    let currency = "LKR";

    for (const row of allFiltered) {
      currency = row.currency || currency;
      if (row.earnings_status === EARNINGS_STATUSES.REVERSED) continue;
      grossCents += toCents(row.transaction_amount);
      commCents += toCents(row.commission_amount);
      adjCents += toCents(row.adjustment_amount || 0);
      netCents += toCents(row.earnings_amount);
    }

    const items = await hydrateEarningsDocs(docs);

    return {
      items,
      meta: buildPageMeta(pagination, total),
      totals: {
        gross_amount: fromCents(grossCents),
        commission_amount: fromCents(commCents),
        adjustment_amount: fromCents(adjCents),
        net_earnings: fromCents(netCents),
        count: total,
        currency
      }
    };
  }

  async function getProviderEarningDetail(providerIdParam, earningId, user) {
    const provider = await resolveProviderForRequest(providerIdParam, user);
    if (!mongoose.Types.ObjectId.isValid(String(earningId))) {
      throw new AppError("Invalid earnings identifier.", 400, "INVALID_EARNINGS_ID");
    }

    const doc = await EarningsModel.findById(earningId).lean();
    if (!doc) {
      throw new AppError("Earnings transaction not found.", 404, "EARNINGS_NOT_FOUND");
    }

    if (String(doc.provider_id) !== String(provider._id)) {
      throw new AppError(
        "You do not have permission to view this earnings record.",
        403,
        "FORBIDDEN"
      );
    }

    const [hydrated] = await hydrateEarningsDocs([doc]);
    return hydrated;
  }

  async function exportProviderEarningsCsv(providerIdParam, user, query = {}) {
    const provider = await resolveProviderForRequest(providerIdParam, user);
    await syncProviderEarnings(provider._id);

    const { impossible, filter } = await buildEarningsFilter({
      providerId: provider._id,
      query
    });

    const headers = [
      "Date",
      "Earnings Reference",
      "Booking ID",
      "Payment Reference",
      "Service",
      "Category",
      "Gross Amount",
      "Commission Amount",
      "Commission Rate (%)",
      "Adjustment Amount",
      "Net Earnings",
      "Currency",
      "Status"
    ];

    if (impossible) {
      return headers.join(",") + "\n";
    }

    const docs = await EarningsModel.find(filter)
      .sort({ calculated_at: -1, _id: -1 })
      .limit(5000)
      .lean();

    const rows = await hydrateEarningsDocs(docs);
    const lines = [headers.join(",")];

    for (const row of rows) {
      const dt = row.calculated_at ? new Date(row.calculated_at).toISOString() : "";
      lines.push(
        [
          dt,
          row.earnings_reference,
          row.booking_reference || row.booking_id,
          row.payment_reference || row.payment_id,
          row.service_name,
          row.category_name || "",
          row.transaction_amount.toFixed(2),
          row.commission_amount.toFixed(2),
          Number(row.commission_rate || 0).toFixed(2),
          row.adjustment_amount.toFixed(2),
          row.earnings_amount.toFixed(2),
          row.currency,
          row.earnings_status
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }

    return lines.join("\n") + "\n";
  }

  async function listAllEarningsAdmin(query = {}) {
    const pagination = getPagination(query);
    const sortBy = query.sortBy || "calculated_at";
    const sortOrder = query.sortOrder === "asc" ? 1 : -1;

    const { impossible, filter } = await buildEarningsFilter({
      providerId: query.provider_id || null,
      query
    });

    if (impossible) {
      return { items: [], meta: buildPageMeta(pagination, 0) };
    }

    const [docs, total] = await Promise.all([
      EarningsModel.find(filter)
        .sort({ [sortBy]: sortOrder, _id: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
      EarningsModel.countDocuments(filter)
    ]);

    const items = await hydrateEarningsDocs(docs);
    return { items, meta: buildPageMeta(pagination, total) };
  }

  async function getEarningByIdAdmin(earningId) {
    if (!mongoose.Types.ObjectId.isValid(String(earningId))) {
      throw new AppError("Invalid earnings identifier.", 400, "INVALID_EARNINGS_ID");
    }
    const doc = await EarningsModel.findById(earningId).lean();
    if (!doc) {
      throw new AppError("Earnings record not found.", 404, "EARNINGS_NOT_FOUND");
    }
    const [hydrated] = await hydrateEarningsDocs([doc]);
    return hydrated;
  }

  async function updateEarningsStatusAdmin(earningId, { status, reason }, adminUser, req = null) {
    if (!mongoose.Types.ObjectId.isValid(String(earningId))) {
      throw new AppError("Invalid earnings identifier.", 400, "INVALID_EARNINGS_ID");
    }
    const earning = await EarningsModel.findById(earningId);
    if (!earning) {
      throw new AppError("Earnings record not found.", 404, "EARNINGS_NOT_FOUND");
    }

    const currentStatus = earning.earnings_status;
    if (currentStatus === status) {
      const [hydrated] = await hydrateEarningsDocs([earning]);
      return hydrated;
    }

    const allowed = EARNINGS_STATUS_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(status)) {
      throw new AppError(
        `Invalid earnings status transition from "${currentStatus}" to "${status}".`,
        400,
        "INVALID_STATUS_TRANSITION"
      );
    }

    const previousState = {
      earnings_status: currentStatus,
      adjustment_reason: earning.adjustment_reason
    };

    earning.earnings_status = status;
    if (reason) {
      earning.adjustment_reason = reason;
    }
    await earning.save();

    await auditLogger({
      req,
      actorId: adminUser?._id || adminUser?.id || null,
      actorRole: adminUser?.user_role || adminUser?.role || USER_ROLES.ADMIN,
      eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
      action: "UPDATE_EARNINGS_STATUS",
      resourceType: "Earnings",
      resourceId: String(earning._id),
      previousState,
      newState: { earnings_status: status, reason: reason || null },
      outcome: AUDIT_OUTCOMES.SUCCESS
    }).catch(() => {});

    await notifyEarningsUpdate(
      async () => (await ProviderModel.findById(earning.provider_id))?.user_id,
      earning,
      "Earnings status updated",
      `Your earnings status is now ${status}.`
    );

    const [hydrated] = await hydrateEarningsDocs([earning]);
    return hydrated;
  }

  async function adjustEarningsAdmin(
    earningId,
    { adjustment_amount, reason, partial = false },
    adminUser,
    req = null
  ) {
    if (!mongoose.Types.ObjectId.isValid(String(earningId))) {
      throw new AppError("Invalid earnings identifier.", 400, "INVALID_EARNINGS_ID");
    }
    const earning = await EarningsModel.findById(earningId);
    if (!earning) {
      throw new AppError("Earnings record not found.", 404, "EARNINGS_NOT_FOUND");
    }

    if (!ADJUSTABLE_EARNINGS_STATUSES.includes(earning.earnings_status)) {
      throw new AppError(
        `Earnings with status "${earning.earnings_status}" cannot be adjusted.`,
        409,
        "EARNINGS_NOT_ADJUSTABLE"
      );
    }

    const baseNetCents = toCents(earning.transaction_amount) - toCents(earning.commission_amount);
    const totalAdjCents = toCents(earning.adjustment_amount || 0) + toCents(adjustment_amount);
    const updatedEarningsCents = baseNetCents + totalAdjCents;

    if (updatedEarningsCents < 0) {
      throw new AppError(
        "Adjustment would result in negative net earnings.",
        400,
        "INVALID_ADJUSTMENT"
      );
    }

    const previousState = {
      adjustment_amount: earning.adjustment_amount,
      earnings_amount: earning.earnings_amount,
      earnings_status: earning.earnings_status,
      adjustment_reason: earning.adjustment_reason
    };

    earning.adjustment_amount = fromCents(totalAdjCents);
    earning.earnings_amount = fromCents(updatedEarningsCents);
    earning.adjustment_reason = reason;
    earning.earnings_status = partial
      ? EARNINGS_STATUSES.PARTIALLY_ADJUSTED
      : EARNINGS_STATUSES.ADJUSTED;

    await earning.save();

    await auditLogger({
      req,
      actorId: adminUser?._id || adminUser?.id || null,
      actorRole: adminUser?.user_role || adminUser?.role || USER_ROLES.ADMIN,
      eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
      action: "ADJUST_PROVIDER_EARNINGS",
      resourceType: "Earnings",
      resourceId: String(earning._id),
      previousState,
      newState: {
        adjustment_amount: earning.adjustment_amount,
        earnings_amount: earning.earnings_amount,
        earnings_status: earning.earnings_status,
        adjustment_reason: reason
      },
      outcome: AUDIT_OUTCOMES.SUCCESS
    }).catch(() => {});

    await notifyEarningsUpdate(
      async () => (await ProviderModel.findById(earning.provider_id))?.user_id,
      earning,
      "Earnings adjusted",
      "Your earnings record was updated."
    );

    const [hydrated] = await hydrateEarningsDocs([earning]);
    return hydrated;
  }

  return {
    resolveProviderForRequest,
    findApplicableCommissionRule,
    calculateEarningsForPayment,
    syncProviderEarnings,
    getProviderEarningsSummary,
    listProviderEarnings,
    getProviderEarningDetail,
    exportProviderEarningsCsv,
    listAllEarningsAdmin,
    getEarningByIdAdmin,
    updateEarningsStatusAdmin,
    adjustEarningsAdmin
  };
}

let defaultEarningsService;
function getDefaultEarningsService() {
  if (!defaultEarningsService) {
    defaultEarningsService = createEarningsService();
  }
  return defaultEarningsService;
}

module.exports = {
  createEarningsService,
  getDefaultEarningsService,
  computeCommissionCents,
  resolveDateWindow,
  buildEarningsReference,
  escapeCsvCell
};
