const {
  User,
  Provider,
  Service,
  Booking,
  Schedule,
  Earnings,
  Payout,
  Review,
  Dispute
} = require("../models");
const {
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  SERVICE_STATUSES,
  BOOKING_STATUSES,
  EARNINGS_STATUSES,
  PAYOUT_STATUSES,
  REVIEW_STATUSES,
  DISPUTE_STATUSES
} = require("../constants/enums");

const defaultModels = {
  User,
  Provider,
  Service,
  Booking,
  Schedule,
  Earnings,
  Payout,
  Review,
  Dispute
};

const VALID_PERIODS = new Set(["7d", "30d", "90d", "1y"]);
const DAYS_MAP = { "7d": 7, "30d": 30, "90d": 90, "1y": 365 };
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TIMEZONE = "Asia/Colombo";

const CACHE_TTL_MS = 15_000;
const CACHE_MAX_ENTRIES = 100;
const dashboardCache = new Map();
const inflightRequests = new Map();

function normalizePeriod(period) {
  return VALID_PERIODS.has(period) ? period : "30d";
}

function verificationLabel(provider) {
  if (!provider) return "Not Submitted";
  const noDocs = !(provider.verification_documents || []).length;
  return provider.verification_status === PROVIDER_VERIFICATION_STATUSES.PENDING && noDocs
    ? "Not Submitted"
    : provider.verification_status || PROVIDER_VERIFICATION_STATUSES.PENDING;
}

function resolveDisplayName(provider, user) {
  if (provider?.provider_type === PROVIDER_TYPES.BUSINESS && provider?.business_information?.business_name) {
    return provider.business_information.business_name;
  }
  const fullName = `${user?.first_name || ""} ${user?.last_name || ""}`.trim();
  return fullName || "Service Provider";
}

function buildCacheKey(userId, period) {
  return `${String(userId)}:${period}`;
}

async function withCache(userId, period, filters, deps, loader) {
  if (deps !== defaultModels) {
    return loader();
  }

  const key = buildCacheKey(userId, period);
  const forceRefresh = filters?.refresh === "true";
  if (!forceRefresh) {
    const cached = dashboardCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (inflightRequests.has(key)) {
      return inflightRequests.get(key);
    }
  }

  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      if (dashboardCache.size >= CACHE_MAX_ENTRIES) {
        const oldestKey = dashboardCache.keys().next().value;
        dashboardCache.delete(oldestKey);
      }
      dashboardCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
      return value;
    })
    .finally(() => {
      if (inflightRequests.get(key) === promise) {
        inflightRequests.delete(key);
      }
    });

  inflightRequests.set(key, promise);
  return promise;
}

function buildEmptyDashboard(period, user) {
  return {
    period,
    profile: {
      providerId: null,
      displayName: resolveDisplayName(null, user),
      providerType: PROVIDER_TYPES.INDIVIDUAL,
      profileImage: user?.profile_image || null,
      city: null,
      profileCompleted: false,
      accountStatus: user?.account_status || PROVIDER_ACCOUNT_STATUSES.PENDING,
      verificationStatus: "Not Submitted",
      verificationRejectionReason: null
    },
    kpis: {
      totalBookings: 0,
      pendingRequests: 0,
      activeJobs: 0,
      completedJobs: 0,
      cancelledOrRejected: 0,
      completionRate: 0,
      totalServices: 0,
      activeServices: 0,
      totalEarnings: 0,
      availableEarnings: 0,
      pendingEarnings: 0,
      paidOutEarnings: 0,
      pendingPayoutsCount: 0,
      pendingPayoutsAmount: 0,
      completedPayoutsAmount: 0,
      averageRating: 0,
      totalReviews: 0,
      openDisputes: 0
    },
    bookingStatusBreakdown: [],
    bookingTrend: [],
    recentBookings: [],
    recentReviews: [],
    generatedAt: new Date().toISOString()
  };
}

async function getProviderDashboardSummary(userId, filters = {}, deps = defaultModels) {
  const models = { ...defaultModels, ...deps };
  const period = normalizePeriod(filters?.period);

  return withCache(userId, period, filters, deps, async () => {
    const [user, provider] = await Promise.all([
      models.User.findById(userId)
        .select("first_name last_name email profile_image account_status")
        .lean(),
      models.Provider.findOne({ user_id: userId })
        .select(
          "provider_type business_information.business_name coverage_area.cities profile_completed account_status verification_status verification_rejection_reason verification_documents._id rating_average rating_count"
        )
        .lean()
    ]);

    if (!provider) {
      return buildEmptyDashboard(period, user);
    }

    const providerId = provider._id;
    const now = new Date();
    const days = DAYS_MAP[period] || 30;
    const periodStart = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const groupByDay = period === "7d" || period === "30d";

    const trendGroupId = groupByDay
      ? {
          year: { $year: { date: "$created_at", timezone: TIMEZONE } },
          month: { $month: { date: "$created_at", timezone: TIMEZONE } },
          day: { $dayOfMonth: { date: "$created_at", timezone: TIMEZONE } }
        }
      : {
          year: { $year: { date: "$created_at", timezone: TIMEZONE } },
          month: { $month: { date: "$created_at", timezone: TIMEZONE } }
        };
    const trendSort = groupByDay
      ? { "_id.year": 1, "_id.month": 1, "_id.day": 1 }
      : { "_id.year": 1, "_id.month": 1 };

    const openDisputeStatuses = [
      DISPUTE_STATUSES.SUBMITTED,
      DISPUTE_STATUSES.UNDER_REVIEW,
      DISPUTE_STATUSES.IN_INVESTIGATION,
      DISPUTE_STATUSES.ESCALATED
    ].filter(Boolean);

    const [
      bookingStatusAgg,
      bookingTrendAgg,
      recentBookingsRaw,
      totalServices,
      activeServices,
      earningsAgg,
      payoutAgg,
      reviewAgg,
      recentReviewsRaw,
      openDisputesAgg
    ] = await Promise.all([
      models.Booking.aggregate([
        { $match: { provider_id: providerId } },
        { $group: { _id: "$booking_status", count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } }
      ]),
      models.Booking.aggregate([
        {
          $match: {
            provider_id: providerId,
            created_at: { $gte: periodStart, $lte: now }
          }
        },
        { $group: { _id: trendGroupId, count: { $sum: 1 } } },
        { $sort: trendSort }
      ]),
      models.Booking.find({ provider_id: providerId })
        .select(
          "booking_reference booking_status service_location total_amount currency requested_at created_at service_id customer_id"
        )
        .populate("service_id", "name")
        .populate({
          path: "customer_id",
          select: "profile_details.first_name profile_details.last_name user_id",
          populate: { path: "user_id", select: "first_name last_name" }
        })
        .sort({ created_at: -1, _id: -1 })
        .limit(20)
        .lean(),
      models.Service.countDocuments({ provider_id: providerId }),
      models.Service.countDocuments({ provider_id: providerId, status: SERVICE_STATUSES.ACTIVE }),
      models.Earnings.aggregate([
        { $match: { provider_id: providerId } },
        {
          $group: {
            _id: "$earnings_status",
            count: { $sum: 1 },
            amount: { $sum: "$earnings_amount" }
          }
        }
      ]),
      models.Payout.aggregate([
        { $match: { provider_id: providerId } },
        {
          $group: {
            _id: "$payout_status",
            count: { $sum: 1 },
            amount: { $sum: "$payout_amount" }
          }
        }
      ]),
      models.Review.aggregate([
        {
          $match: {
            provider_id: providerId,
            review_status: {
              $nin: [REVIEW_STATUSES.HIDDEN, REVIEW_STATUSES.REJECTED, REVIEW_STATUSES.REMOVED]
            }
          }
        },
        {
          $group: {
            _id: null,
            totalReviews: { $sum: 1 },
            averageRating: { $avg: "$rating_value" }
          }
        }
      ]),
      models.Review.find({
        provider_id: providerId,
        review_status: {
          $nin: [REVIEW_STATUSES.HIDDEN, REVIEW_STATUSES.REJECTED, REVIEW_STATUSES.REMOVED]
        }
      })
        .select("rating_value review_text submitted_at created_at service_id")
        .populate("service_id", "name")
        .sort({ submitted_at: -1, created_at: -1 })
        .limit(3)
        .lean(),
      models.Dispute.aggregate([
        { $match: openDisputeStatuses.length ? { dispute_status: { $in: openDisputeStatuses } } : {} },
        {
          $lookup: {
            from: "bookings",
            let: { bid: "$booking_id" },
            pipeline: [
              { $match: { $expr: { $eq: ["$_id", "$$bid"] }, provider_id: providerId } },
              { $project: { _id: 1 } }
            ],
            as: "booking"
          }
        },
        { $match: { "booking.0": { $exists: true } } },
        { $count: "total" }
      ])
    ]);

    const bookingPriority = (status) => {
      if (status === BOOKING_STATUSES.IN_PROGRESS) return 0;
      if (status === BOOKING_STATUSES.CONFIRMED) return 1;
      if (status === BOOKING_STATUSES.ACCEPTED) return 2;
      if (status === BOOKING_STATUSES.REQUESTED) return 3;
      if (status === BOOKING_STATUSES.COMPLETED) return 4;
      return 5;
    };

    const prioritizedBookingsRaw = [...(recentBookingsRaw || [])]
      .sort((a, b) => {
        const diff = bookingPriority(a.booking_status) - bookingPriority(b.booking_status);
        if (diff !== 0) return diff;
        return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
      })
      .slice(0, 7);

    const bookingIds = prioritizedBookingsRaw.map((b) => b._id).filter(Boolean);
    const schedules =
      bookingIds.length && models.Schedule
        ? await models.Schedule.find({ booking_id: { $in: bookingIds } })
            .select("booking_id scheduled_start scheduled_end schedule_status")
            .lean()
        : [];
    const scheduleByBookingId = new Map(
      (schedules || []).map((sch) => [String(sch.booking_id), sch])
    );

    const statusCountMap = new Map();
    for (const item of bookingStatusAgg || []) {
      statusCountMap.set(item._id || "Unknown", Number(item.count || 0));
    }

    const totalBookings = Array.from(statusCountMap.values()).reduce((sum, n) => sum + n, 0);
    const pendingRequests = statusCountMap.get(BOOKING_STATUSES.REQUESTED) || 0;
    const activeJobs =
      (statusCountMap.get(BOOKING_STATUSES.ACCEPTED) || 0) +
      (statusCountMap.get(BOOKING_STATUSES.CONFIRMED) || 0) +
      (statusCountMap.get(BOOKING_STATUSES.IN_PROGRESS) || 0);
    const completedJobs = statusCountMap.get(BOOKING_STATUSES.COMPLETED) || 0;
    const cancelledOrRejected =
      (statusCountMap.get(BOOKING_STATUSES.CANCELLED) || 0) +
      (statusCountMap.get(BOOKING_STATUSES.REJECTED) || 0);
    const completionRate =
      totalBookings > 0 ? Number(((completedJobs / totalBookings) * 100).toFixed(1)) : 0;

    let totalEarnings = 0;
    let availableEarnings = 0;
    let pendingEarnings = 0;
    let paidOutEarnings = 0;

    for (const row of earningsAgg || []) {
      const amt = Number(row.amount || 0);
      const st = row._id;
      if (st !== EARNINGS_STATUSES.REVERSED) {
        totalEarnings += amt;
      }
      if (
        st === EARNINGS_STATUSES.AVAILABLE ||
        st === EARNINGS_STATUSES.CONFIRMED ||
        st === EARNINGS_STATUSES.PARTIALLY_ADJUSTED ||
        st === EARNINGS_STATUSES.ADJUSTED
      ) {
        availableEarnings += amt;
      } else if (
        st === EARNINGS_STATUSES.PENDING ||
        st === EARNINGS_STATUSES.CALCULATED ||
        st === EARNINGS_STATUSES.ON_HOLD
      ) {
        pendingEarnings += amt;
      } else if (st === EARNINGS_STATUSES.PAID_OUT) {
        paidOutEarnings += amt;
      }
    }

    const pendingPayoutStatuses = new Set([
      PAYOUT_STATUSES.PENDING,
      PAYOUT_STATUSES.AWAITING_APPROVAL,
      PAYOUT_STATUSES.APPROVED,
      PAYOUT_STATUSES.PROCESSING
    ]);
    let pendingPayoutsCount = 0;
    let pendingPayoutsAmount = 0;
    let completedPayoutsAmount = 0;

    for (const row of payoutAgg || []) {
      const amt = Number(row.amount || 0);
      const cnt = Number(row.count || 0);
      if (pendingPayoutStatuses.has(row._id)) {
        pendingPayoutsCount += cnt;
        pendingPayoutsAmount += amt;
      } else if (row._id === PAYOUT_STATUSES.SUCCESSFUL) {
        completedPayoutsAmount += amt;
      }
    }

    const aggTotalReviews = Number(reviewAgg?.[0]?.totalReviews || 0);
    const totalReviews = aggTotalReviews > 0 ? aggTotalReviews : Number(provider.rating_count || 0);
    const averageRating =
      aggTotalReviews > 0
        ? Number(Number(reviewAgg[0].averageRating || 0).toFixed(2))
        : Number(Number(provider.rating_average || 0).toFixed(2));

    const openDisputes = Number(openDisputesAgg?.[0]?.total || 0);

    const bookingTrend = (bookingTrendAgg || []).map((item) => ({
      label:
        groupByDay && item._id?.day
          ? `${MONTH_LABELS[(item._id.month || 1) - 1]} ${item._id.day}`
          : `${MONTH_LABELS[(item._id?.month || 1) - 1]} ${item._id?.year || ""}`.trim(),
      value: Number(item.count || 0)
    }));

    const recentBookings = prioritizedBookingsRaw.map((b) => {
      const sch = scheduleByBookingId.get(String(b._id));
      const custFirst =
        b.customer_id?.profile_details?.first_name || b.customer_id?.user_id?.first_name || "";
      const custLast =
        b.customer_id?.profile_details?.last_name || b.customer_id?.user_id?.last_name || "";
      const customerName = `${custFirst} ${custLast}`.trim() || "Customer";
      return {
        _id: String(b._id),
        booking_reference: b.booking_reference || "",
        booking_status: b.booking_status || "",
        service_name: b.service_id?.name || "Service",
        customer_name: customerName,
        city: b.service_location?.city || "",
        total_amount: Number(b.total_amount || 0),
        currency: b.currency || "LKR",
        scheduled_start: sch?.scheduled_start || null,
        created_at: b.created_at || b.requested_at || null
      };
    });

    const recentReviews = (recentReviewsRaw || []).map((r) => ({
      _id: String(r._id),
      rating_value: Number(r.rating_value || 0),
      review_text: r.review_text || "",
      service_name: r.service_id?.name || "Service",
      submitted_at: r.submitted_at || r.created_at || null
    }));

    return {
      period,
      profile: {
        providerId: String(provider._id),
        displayName: resolveDisplayName(provider, user),
        providerType: provider.provider_type || PROVIDER_TYPES.INDIVIDUAL,
        profileImage: user?.profile_image || null,
        city: (provider.coverage_area?.cities || [])[0] || null,
        profileCompleted: Boolean(provider.profile_completed),
        accountStatus: provider.account_status || user?.account_status || PROVIDER_ACCOUNT_STATUSES.PENDING,
        verificationStatus: verificationLabel(provider),
        verificationRejectionReason: provider.verification_rejection_reason || null
      },
      kpis: {
        totalBookings,
        pendingRequests,
        activeJobs,
        completedJobs,
        cancelledOrRejected,
        completionRate,
        totalServices,
        activeServices,
        totalEarnings,
        availableEarnings,
        pendingEarnings,
        paidOutEarnings,
        pendingPayoutsCount,
        pendingPayoutsAmount,
        completedPayoutsAmount,
        averageRating,
        totalReviews,
        openDisputes
      },
      bookingStatusBreakdown: (bookingStatusAgg || []).map((s) => ({
        status: s._id || "Unknown",
        count: Number(s.count || 0)
      })),
      bookingTrend,
      recentBookings,
      recentReviews,
      generatedAt: new Date().toISOString()
    };
  });
}

module.exports = {
  getProviderDashboardSummary,
  verificationLabel,
  normalizePeriod
};
