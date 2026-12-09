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
  return { createdAt: { $gte: start, $lte: end } };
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
  const models = { ...defaultModels, ...deps };
  const dateFilter = buildCreatedAtFilter(filters);
  const bookingFilter = { ...dateFilter };
  if (filters.bookingStatus) bookingFilter.booking_status = filters.bookingStatus;

  const serviceIds = await resolveCategoryServiceIds(filters, models);
  if (serviceIds !== null) {
    bookingFilter.service_id = { $in: serviceIds };
  }

  const openDisputeStatuses = [
    DISPUTE_STATUSES.OPEN,
    DISPUTE_STATUSES.UNDER_REVIEW,
    DISPUTE_STATUSES.ESCALATED,
    DISPUTE_STATUSES.AWAITING_RESPONSE
  ].filter(Boolean);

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
    models.Booking.countDocuments(bookingFilter),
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
          _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
          count: { $sum: 1 }
        }
      },
      { $sort: { "_id.year": 1, "_id.month": 1 } }
    ]),
    models.Booking.find(bookingFilter)
      .select("booking_reference booking_status createdAt customer_id service_id")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean()
  ]);

  const monthlyTrend = (monthlyBookingsAgg || []).map((item) => ({
    month: `${MONTH_LABELS[(item._id.month || 1) - 1]} ${item._id.year}`,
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
}

async function getBookingReports(filters = {}, deps = defaultModels) {
  const models = { ...defaultModels, ...deps };
  const dateFilter = buildCreatedAtFilter(filters);
  const bookingFilter = { ...dateFilter };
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
      {
        $lookup: {
          from: "services",
          localField: "service_id",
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
          _id: { $ifNull: ["$category.category_name", "Uncategorized"] },
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1 } }
    ]),
    models.Booking.find(bookingFilter)
      .select("booking_reference booking_status service_location createdAt customer_id provider_id service_id")
      .sort({ createdAt: -1 })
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
}

async function getFinancialReports(filters = {}, deps = defaultModels) {
  const models = { ...defaultModels, ...deps };
  const dateFilter = buildCreatedAtFilter(filters);
  const paymentFilter = { ...dateFilter };
  if (filters.paymentStatus) paymentFilter.payment_status = filters.paymentStatus;

  const [paymentSummary, commissionSummary, earningsSummary, payoutSummary] = await Promise.all([
    models.Payment.aggregate([
      { $match: paymentFilter },
      {
        $group: {
          _id: "$payment_status",
          count: { $sum: 1 },
          totalAmount: { $sum: "$amount" }
        }
      }
    ]),
    models.Commission.aggregate([
      { $match: dateFilter },
      {
        $group: {
          _id: "$commission_status",
          count: { $sum: 1 },
          grossAmount: { $sum: "$gross_amount" },
          commissionAmount: { $sum: "$commission_amount" }
        }
      }
    ]),
    models.Earnings.aggregate([
      { $match: dateFilter },
      {
        $group: {
          _id: "$earnings_status",
          count: { $sum: 1 },
          netAmount: { $sum: "$net_earnings" }
        }
      }
    ]),
    models.Payout.aggregate([
      { $match: dateFilter },
      {
        $group: {
          _id: "$payout_status",
          count: { $sum: 1 },
          totalAmount: { $sum: "$payout_amount" }
        }
      }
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
    }))
  };
}

async function getOperationalReports(filters = {}, deps = defaultModels) {
  const models = { ...defaultModels, ...deps };
  const dateFilter = buildCreatedAtFilter(filters);

  const [
    userStatuses,
    providerVerifications,
    reviewAgg,
    disputeBreakdown
  ] = await Promise.all([
    models.User.aggregate([
      { $match: dateFilter },
      { $group: { _id: "$account_status", count: { $sum: 1 } } }
    ]),
    models.Provider.aggregate([
      { $group: { _id: "$verification_status", count: { $sum: 1 } } }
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
      }
    ])
  ]);

  return {
    userStatuses: (userStatuses || []).map((u) => ({ status: u._id || USER_STATUSES.ACTIVE, count: u.count })),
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
}

async function exportAnalyticsCsv(reportType = "overview", filters = {}, deps = defaultModels) {
  if (reportType === "bookings") {
    const data = await getBookingReports({ ...filters, page: 1, limit: 100 }, deps);
    return toCsv(
      ["Booking Reference", "Status", "City", "Created At"],
      data.bookings.map((b) => [
        b.booking_reference,
        b.booking_status,
        b.service_location?.city || "",
        b.createdAt ? new Date(b.createdAt).toISOString() : ""
      ])
    );
  }

  if (reportType === "financials") {
    const data = await getFinancialReports(filters, deps);
    const rows = [
      ...data.payments.map((p) => ["Payment", p.status, p.count, p.totalAmount]),
      ...data.commissions.map((c) => ["Commission", c.status, c.count, c.commissionAmount]),
      ...data.payouts.map((po) => ["Payout", po.status, po.count, po.totalAmount])
    ];
    return toCsv(["Type", "Status", "Count", "Amount (LKR)"], rows);
  }

  if (reportType === "operations") {
    const data = await getOperationalReports(filters, deps);
    const rows = [
      ...data.userStatuses.map((u) => ["User Status", u.status, u.count]),
      ...data.providerVerifications.map((p) => ["Provider Verification", p.status, p.count]),
      ...data.disputes.map((d) => [`Dispute (${d.category})`, d.status, d.count])
    ];
    return toCsv(["Metric", "Status", "Count"], rows);
  }

  const overview = await getOverviewAnalytics(filters, deps);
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
