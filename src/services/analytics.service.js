const mongoose = require("mongoose");
const {
  User,
  Customer,
  Provider,
  Service,
  ServiceCategory,
  Booking,
  Payment,
  Commission,
  Earnings,
  Payout,
  Review,
  Dispute
} = require("../models");
const {
  USER_ROLES,
  USER_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  BOOKING_STATUSES,
  PAYMENT_STATUSES,
  DISPUTE_STATUSES
} = require("../constants/enums");

const defaultModels = {
  User,
  Customer,
  Provider,
  Service,
  ServiceCategory,
  Booking,
  Payment,
  Commission,
  Earnings,
  Payout,
  Review,
  Dispute
};

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const ANALYTICS_CACHE_TTL_MS = 15_000;
const ANALYTICS_CACHE_MAX_ENTRIES = 100;
const analyticsCache = new Map();
const inflightAnalyticsRequests = new Map();

function buildAnalyticsCacheKey(scope, filters = {}) {
  const { refresh, ...stableFilters } = filters || {};
  const sortedKeys = Object.keys(stableFilters).sort();
  const normalized = {};
  for (const key of sortedKeys) {
    if (stableFilters[key] !== undefined && stableFilters[key] !== "") {
      normalized[key] = stableFilters[key];
    }
  }
  return `${scope}:${JSON.stringify(normalized)}`;
}

async function withAnalyticsCache(scope, filters, deps, loader) {
  // Always bypass cache for injected mock deps (unit tests) or explicit manual refresh
  if (deps !== defaultModels || filters?.refresh === "true") {
    return loader();
  }

  const key = buildAnalyticsCacheKey(scope, filters);
  const now = Date.now();
  const cached = analyticsCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  if (inflightAnalyticsRequests.has(key)) {
    return inflightAnalyticsRequests.get(key);
  }

  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      if (analyticsCache.size >= ANALYTICS_CACHE_MAX_ENTRIES) {
        const oldestKey = analyticsCache.keys().next().value;
        analyticsCache.delete(oldestKey);
      }
      analyticsCache.set(key, { value, expiresAt: Date.now() + ANALYTICS_CACHE_TTL_MS });
      return value;
    })
    .finally(() => {
      inflightAnalyticsRequests.delete(key);
    });

  inflightAnalyticsRequests.set(key, promise);
  return promise;
}

function resolveDateRange(filters = {}) {
  const now = new Date();
  if (filters.startDate || filters.endDate) {
    const start = filters.startDate ? new Date(filters.startDate) : new Date(0);
    const end = filters.endDate ? new Date(filters.endDate) : now;
    return { start, end };
  }

  const daysMap = { "7d": 7, "30d": 30, "90d": 90, "1y": 365 };
  const days = daysMap[filters.period] || 30;
  const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { start, end: now };
}

function buildCreatedAtFilter(filters = {}) {
  const { start, end } = resolveDateRange(filters);
  return { created_at: { $gte: start, $lte: end } };
}

function escapeCsvCell(value) {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return lines.join("\n");
}

async function resolveCategoryServiceIds(filters, models) {
  if (!filters.categoryId || !models.Service) return null;
  const categoryObjId = mongoose.Types.ObjectId.isValid(filters.categoryId)
    ? new mongoose.Types.ObjectId(filters.categoryId)
    : filters.categoryId;
  const services = await models.Service.find({ category_id: categoryObjId }).select("_id").lean();
  return services.map((s) => s._id);
}

async function getOverviewAnalytics(filters = {}, deps = defaultModels) {
  return withAnalyticsCache("overview", filters, deps, async () => {
    const models = { ...defaultModels, ...deps };
  const dateFilter = buildCreatedAtFilter(filters);
  const bookingFilter = { ...dateFilter };
  if (filters.bookingStatus) bookingFilter.booking_status = filters.bookingStatus;

  const serviceIds = await resolveCategoryServiceIds(filters, models);
  if (serviceIds !== null) {
    bookingFilter.service_id = { $in: serviceIds };
  }

  const openDisputeStatuses = [
    DISPUTE_STATUSES.SUBMITTED,
    DISPUTE_STATUSES.UNDER_REVIEW,
    DISPUTE_STATUSES.IN_INVESTIGATION,
    DISPUTE_STATUSES.ESCALATED
  ].filter(Boolean);

  const TIMEZONE = "Asia/Colombo";
  const groupByDay = filters.period === "7d" || filters.period === "30d";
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

  const [
    totalUsers,
    totalProviders,
    totalBookings,
    openDisputes,
    revenueAgg,
    commissionAgg,
    monthlyBookingsAgg,
    recentBookings
  ] = await Promise.all([
    models.User.countDocuments({ user_role: USER_ROLES.CUSTOMER }),
    models.Provider.countDocuments(),
    models.Booking.countDocuments(),
    models.Dispute.countDocuments(
      openDisputeStatuses.length ? { dispute_status: { $in: openDisputeStatuses } } : {}
    ),
    models.Payment.aggregate([
      { $match: { ...dateFilter, payment_status: PAYMENT_STATUSES.SUCCESSFUL } },
      { $group: { _id: null, total: { $sum: "$amount" } } }
    ]),
    models.Commission.aggregate([
      { $match: dateFilter },
      { $group: { _id: null, total: { $sum: "$commission_amount" } } }
    ]),
    models.Booking.aggregate([
      { $match: bookingFilter },
      {
        $group: {
          _id: trendGroupId,
          count: { $sum: 1 }
        }
      },
      { $sort: trendSort }
    ]),
    models.Booking.find(filters.bookingStatus ? { booking_status: filters.bookingStatus } : {})
      .select("booking_reference booking_status created_at service_location.city")
      .sort({ created_at: -1, _id: -1 })
      .limit(10)
      .lean()
  ]);

  const monthlyTrend = (monthlyBookingsAgg || []).map((item) => ({
    month: groupByDay && item._id.day
      ? `${MONTH_LABELS[(item._id.month || 1) - 1]} ${item._id.day}`
      : `${MONTH_LABELS[(item._id.month || 1) - 1]} ${item._id.year}`,
    value: item.count
  }));

  return {
    kpis: {
      totalUsers,
      totalProviders,
      totalBookings,
      totalRevenue: revenueAgg?.[0]?.total || 0,
      totalCommission: commissionAgg?.[0]?.total || 0,
      openDisputes
    },
    monthlyTrend,
    recentBookings: recentBookings || []
  };
  });
}

async function getBookingReports(filters = {}, deps = defaultModels) {
  return withAnalyticsCache("bookings", filters, deps, async () => {
    const models = { ...defaultModels, ...deps };
  const bookingFilter = {};
  if (filters.startDate || filters.endDate) {
    Object.assign(bookingFilter, buildCreatedAtFilter(filters));
  }
  if (filters.bookingStatus) bookingFilter.booking_status = filters.bookingStatus;

  const serviceIds = await resolveCategoryServiceIds(filters, models);
  if (serviceIds !== null) {
    bookingFilter.service_id = { $in: serviceIds };
  }

  const page = filters.page || 1;
  const limit = filters.limit || 20;
  const skip = (page - 1) * limit;

  const [statusBreakdown, categoryBreakdown, bookings, total] = await Promise.all([
    models.Booking.aggregate([
      { $match: bookingFilter },
      { $group: { _id: "$booking_status", count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]),
    models.Booking.aggregate([
      { $match: bookingFilter },
      { $group: { _id: "$service_id", count: { $sum: 1 } } },
      {
        $lookup: {
          from: "services",
          localField: "_id",
          foreignField: "_id",
          as: "service"
        }
      },
      { $unwind: { path: "$service", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "servicecategories",
          localField: "service.category_id",
          foreignField: "_id",
          as: "category"
        }
      },
      { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: { $ifNull: ["$category.name", { $ifNull: ["$category.category_name", "Uncategorized"] }] },
          count: { $sum: "$count" }
        }
      },
      { $sort: { count: -1, _id: 1 } }
    ]),
    models.Booking.find(bookingFilter)
      .select("booking_reference booking_status service_location total_amount created_at customer_id provider_id service_id")
      .sort({ created_at: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    models.Booking.countDocuments(bookingFilter)
  ]);

  return {
    statusBreakdown: (statusBreakdown || []).map((s) => ({ status: s._id || "Unknown", count: s.count })),
    categoryBreakdown: (categoryBreakdown || []).map((c) => ({ category: c._id, count: c.count })),
    bookings: bookings || [],
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 }
  };
  });
}

async function getFinancialReports(filters = {}, deps = defaultModels) {
  return withAnalyticsCache("financials", filters, deps, async () => {
    const models = { ...defaultModels, ...deps };
  const dateFilter = buildCreatedAtFilter(filters);
  const summaryDateFilter = filters.startDate || filters.endDate ? dateFilter : {};
  const paymentFilter = { ...summaryDateFilter };
  if (filters.paymentStatus) paymentFilter.payment_status = filters.paymentStatus;

  const TIMEZONE = "Asia/Colombo";
  const groupByDay = filters.period === "7d" || filters.period === "30d";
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

  const [paymentSummary, commissionSummary, earningsSummary, payoutSummary, revenueTrendAgg] = await Promise.all([
    models.Payment.aggregate([
      { $match: paymentFilter },
      {
        $group: {
          _id: "$payment_status",
          count: { $sum: 1 },
          totalAmount: { $sum: "$amount" }
        }
      },
      { $sort: { totalAmount: -1, _id: 1 } }
    ]),
    models.Commission.aggregate([
      { $match: summaryDateFilter },
      {
        $group: {
          _id: "$commission_status",
          count: { $sum: 1 },
          grossAmount: { $sum: "$gross_amount" },
          commissionAmount: { $sum: "$commission_amount" }
        }
      },
      { $sort: { commissionAmount: -1, _id: 1 } }
    ]),
    models.Earnings.aggregate([
      { $match: summaryDateFilter },
      {
        $group: {
          _id: "$earnings_status",
          count: { $sum: 1 },
          netAmount: { $sum: { $ifNull: ["$earnings_amount", "$net_earnings"] } }
        }
      },
      { $sort: { netAmount: -1, _id: 1 } }
    ]),
    models.Payout.aggregate([
      { $match: summaryDateFilter },
      {
        $group: {
          _id: "$payout_status",
          count: { $sum: 1 },
          totalAmount: { $sum: "$payout_amount" }
        }
      },
      { $sort: { totalAmount: -1, _id: 1 } }
    ]),
    models.Payment.aggregate([
      { $match: { ...dateFilter, payment_status: PAYMENT_STATUSES.SUCCESSFUL } },
      { $group: { _id: trendGroupId, total: { $sum: "$amount" } } },
      { $sort: trendSort }
    ])
  ]);

  return {
    payments: (paymentSummary || []).map((p) => ({
      status: p._id || "Unknown",
      count: p.count,
      totalAmount: p.totalAmount || 0
    })),
    commissions: (commissionSummary || []).map((c) => ({
      status: c._id || "Unknown",
      count: c.count,
      grossAmount: c.grossAmount || 0,
      commissionAmount: c.commissionAmount || 0
    })),
    earnings: (earningsSummary || []).map((e) => ({
      status: e._id || "Unknown",
      count: e.count,
      netAmount: e.netAmount || 0
    })),
    payouts: (payoutSummary || []).map((po) => ({
      status: po._id || "Unknown",
      count: po.count,
      totalAmount: po.totalAmount || 0
    })),
    revenueTrend: (revenueTrendAgg || []).map((item) => ({
      label: groupByDay && item._id.day
        ? `${MONTH_LABELS[(item._id.month || 1) - 1]} ${item._id.day}`
        : `${MONTH_LABELS[(item._id.month || 1) - 1]} ${item._id.year}`,
      value: item.total || 0
    }))
  };
  });
}

async function getOperationalReports(filters = {}, deps = defaultModels) {
  return withAnalyticsCache("operations", filters, deps, async () => {
    const models = { ...defaultModels, ...deps };
  const dateFilter = filters.startDate || filters.endDate ? buildCreatedAtFilter(filters) : {};

  const [
    userStatuses,
    userRoleSummary,
    providerVerifications,
    reviewAgg,
    disputeBreakdown
  ] = await Promise.all([
    models.User.aggregate([
      { $match: dateFilter },
      { $group: { _id: "$account_status", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } }
    ]),
    models.User.aggregate([
      { $match: dateFilter },
      { $group: { _id: "$user_role", count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]),
    models.Provider.aggregate([
      { $group: { _id: "$verification_status", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } }
    ]),
    models.Review.aggregate([
      { $match: dateFilter },
      {
        $group: {
          _id: null,
          totalReviews: { $sum: 1 },
          averageRating: { $avg: "$rating_value" }
        }
      }
    ]),
    models.Dispute.aggregate([
      { $match: dateFilter },
      {
        $group: {
          _id: { status: "$dispute_status", category: "$dispute_category" },
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1, "_id.category": 1 } }
    ])
  ]);

  return {
    userStatuses: (userStatuses || []).map((u) => ({ status: u._id || USER_STATUSES.ACTIVE, count: u.count })),
    userRoles: (userRoleSummary || []).map((r) => ({ role: r._id || "Unknown", count: r.count })),
    providerVerifications: (providerVerifications || []).map((p) => ({
      status: p._id || PROVIDER_VERIFICATION_STATUSES.PENDING,
      count: p.count
    })),
    reviews: {
      totalReviews: reviewAgg?.[0]?.totalReviews || 0,
      averageRating: Number((reviewAgg?.[0]?.averageRating || 0).toFixed(2))
    },
    disputes: (disputeBreakdown || []).map((d) => ({
      status: d._id?.status || "Unknown",
      category: d._id?.category || "Other",
      count: d.count
    }))
  };
  });
}

async function exportAnalyticsCsv(reportType = "overview", filters = {}, deps = defaultModels) {
  const liveFilters = { ...filters, refresh: "true" };
  if (reportType === "bookings") {
    const data = await getBookingReports({ ...liveFilters, page: 1, limit: 100 }, deps);
    const totalAmountSum = data.bookings.reduce((sum, b) => sum + Number(b.total_amount || 0), 0);
    const exportedCount = data.bookings.length || 1;
    const avgAmount = Math.round(totalAmountSum / exportedCount);
    const completedCount = (data.statusBreakdown || []).find((s) => s.status === "Completed")?.count || 0;
    const totalAll = data.pagination?.total || data.bookings.length || 1;
    const completionRate = `${Math.round((completedCount / totalAll) * 1000) / 10}%`;

    const cityCounts = {};
    for (const b of data.bookings) {
      const city = b.service_location?.city || "Unknown";
      cityCounts[city] = (cityCounts[city] || 0) + 1;
    }
    const cityRows = Object.entries(cityCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([city, count]) => [city, count]);

    const rows = [
      ...data.bookings.map((b) => [
        b.booking_reference || "",
        b.service_location?.city || "",
        b.service_location?.address || "",
        b.total_amount ?? 0,
        b.booking_status || "",
        b.created_at ? new Date(b.created_at).toISOString() : ""
      ]),
      [],
      ["Summary"],
      ["Total Bookings", data.pagination?.total ?? data.bookings.length, "Total Amount (LKR)", totalAmountSum, "Avg Booking (LKR)", avgAmount],
      ["Completion Rate", completionRate],
      [],
      ["Status Breakdown", "Count"],
      ...(data.statusBreakdown || []).map((s) => [s.status, s.count]),
      [],
      ["Category Breakdown", "Count"],
      ...(data.categoryBreakdown || []).map((c) => [c.category, c.count]),
      [],
      ["City Breakdown", "Count"],
      ...cityRows
    ];
    return toCsv(
      ["Booking Reference", "City", "Address", "Amount (LKR)", "Status", "Created At"],
      rows
    );
  }

  if (reportType === "financials") {
    const data = await getFinancialReports(liveFilters, deps);
    const totalPayments = data.payments.reduce((s, p) => s + Number(p.totalAmount || 0), 0);
    const successfulPayments = data.payments
      .filter((p) => p.status === "Successful")
      .reduce((s, p) => s + Number(p.totalAmount || 0), 0);
    const totalCommissions = data.commissions.reduce((s, c) => s + Number(c.commissionAmount || 0), 0);
    const totalPayouts = data.payouts.reduce((s, po) => s + Number(po.totalAmount || 0), 0);
    const rows = [
      ...data.payments.map((p) => ["Payment", p.status, p.count, p.totalAmount]),
      ...data.commissions.map((c) => ["Commission", c.status, c.count, c.commissionAmount]),
      ...data.earnings.map((e) => ["Earnings", e.status, e.count, e.netAmount]),
      ...data.payouts.map((po) => ["Payout", po.status, po.count, po.totalAmount]),
      [],
      ["Summary"],
      ["Total Payments (LKR)", totalPayments, "Successful Payments (LKR)", successfulPayments],
      ["Total Commissions (LKR)", totalCommissions, "Total Payouts (LKR)", totalPayouts]
    ];
    return toCsv(["Type", "Status", "Count", "Amount (LKR)"], rows);
  }

  if (reportType === "operations") {
    const data = await getOperationalReports(liveFilters, deps);
    const totalUsers = (data.userStatuses || []).reduce((s, u) => s + Number(u.count || 0), 0);
    const totalProviders = (data.providerVerifications || []).reduce((s, p) => s + Number(p.count || 0), 0);
    const totalDisputes = (data.disputes || []).reduce((s, d) => s + Number(d.count || 0), 0);
    const rows = [
      ...data.userStatuses.map((u) => ["User Status", u.status, u.count]),
      ...(data.userRoles || []).map((r) => ["User Type", r.role, r.count]),
      ...data.providerVerifications.map((p) => ["Provider Verification", p.status, p.count]),
      ...data.disputes.map((d) => [`Dispute (${d.category})`, d.status, d.count]),
      [],
      ["Summary"],
      ["Total Users", totalUsers, "Total Providers", totalProviders],
      ["Total Reviews", data.reviews?.totalReviews ?? 0, "Average Rating", `${data.reviews?.averageRating ?? 0} / 5`],
      ["Total Disputes", totalDisputes]
    ];
    return toCsv(["Metric", "Status / Category", "Count"], rows);
  }

  const overview = await getOverviewAnalytics(liveFilters, deps);
  return toCsv(
    ["Metric", "Value"],
    [
      ["Total Customers", overview.kpis.totalUsers],
      ["Total Providers", overview.kpis.totalProviders],
      ["Total Bookings", overview.kpis.totalBookings],
      ["Total Revenue (LKR)", overview.kpis.totalRevenue],
      ["Total Commission (LKR)", overview.kpis.totalCommission],
      ["Open Disputes", overview.kpis.openDisputes]
    ]
  );
}

module.exports = {
  resolveDateRange,
  getOverviewAnalytics,
  getBookingReports,
  getFinancialReports,
  getOperationalReports,
  exportAnalyticsCsv
};
