const User = require("../models/User");
const Provider = require("../models/Provider");
const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const bookingService = require("./bookingService");
const { countTransactionsNeedingAttention } = require("./adminPaymentMonitoring.service");
const Payout = require("../models/Payout");
const Dispute = require("../models/Dispute");
const AuditLog = require("../models/AuditLog");
const {
  USER_ROLES,
  USER_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  BOOKING_STATUSES,
  PAYOUT_STATUSES,
  DISPUTE_STATUSES,
  AUDIT_EVENT_TYPES
} = require("../constants/enums");

const HTTP_ACTION_REGEX = /^(GET|POST|PUT|PATCH|DELETE)\s+/i;

const HTTP_TO_SEMANTIC_ACTIONS = [
  { pattern: /^PATCH\s+\/api\/admin\/settings\b/i, semanticActions: ["UPDATE_PLATFORM_SETTINGS"] },
  { pattern: /^PATCH\s+\/api\/admin\/users\/[^/]+\/status\b/i, semanticActions: ["UPDATE_USER_STATUS"] },
  { pattern: /^PATCH\s+\/api\/admin\/providers\/[^/]+\/status\b/i, semanticActions: ["UPDATE_USER_STATUS", "UPDATE_PROVIDER_STATUS"] },
  { pattern: /^PATCH\s+\/api\/admin\/providers\/[^/]+\/verification\b/i, semanticActions: ["REVIEW_PROVIDER_VERIFICATION"] },
  { pattern: /^PATCH\s+\/api\/admin\/services\/[^/]+\/status\b/i, semanticActions: ["UPDATE_SERVICE_STATUS"] },
  { pattern: /^PATCH\s+\/api\/admin\/categories\/[^/]+\/status\b/i, semanticActions: ["UPDATE_CATEGORY_STATUS"] }
];

const SEMANTIC_DESCRIPTIONS = {
  UPDATE_PLATFORM_SETTINGS: "Updated platform settings",
  UPDATE_USER_STATUS: "Updated user account status",
  UPDATE_PROVIDER_STATUS: "Updated provider account status",
  REVIEW_PROVIDER_VERIFICATION: "Reviewed provider verification",
  UPDATE_SERVICE_STATUS: "Updated service status",
  UPDATE_CATEGORY_STATUS: "Updated service category status"
};

const HTTP_DESCRIPTIONS = [
  { pattern: /^PATCH\s+\/api\/admin\/settings\b/i, label: "Updated platform settings" },
  { pattern: /^PATCH\s+\/api\/admin\/providers\/[^/]+\/verification\b/i, label: "Updated provider verification" },
  { pattern: /^PATCH\s+\/api\/admin\/providers\/[^/]+\/status\b/i, label: "Updated provider account status" },
  { pattern: /^PATCH\s+\/api\/admin\/users\/[^/]+\/status\b/i, label: "Updated user account status" },
  { pattern: /^PATCH\s+\/api\/admin\/services\/[^/]+\/status\b/i, label: "Updated service status" },
  { pattern: /^PATCH\s+\/api\/admin\/categories\/[^/]+\/status\b/i, label: "Updated service category status" }
];

function isHttpRequestLog(action = "") {
  return HTTP_ACTION_REGEX.test(action);
}

function formatAuditDescription(log) {
  const action = String(log?.action || "").trim();
  if (!action) return "Administrative action";

  if (SEMANTIC_DESCRIPTIONS[action]) {
    return SEMANTIC_DESCRIPTIONS[action];
  }

  for (const entry of HTTP_DESCRIPTIONS) {
    if (entry.pattern.test(action)) {
      return entry.label;
    }
  }

  if (isHttpRequestLog(action)) {
    const [method, rawPath = ""] = action.split(/\s+/, 2);
    const verbMap = {
      GET: "Viewed",
      POST: "Created",
      PATCH: "Updated",
      PUT: "Updated",
      DELETE: "Deleted"
    };
    const verb = verbMap[method.toUpperCase()] || "Performed";
    const cleanPath = rawPath
      .replace(/^\/api\/admin\//i, "")
      .replace(/^\/api\//i, "")
      .replace(/\/:[^/]+/g, "")
      .replace(/\//g, " ")
      .trim();
    return cleanPath ? `${verb} ${cleanPath}` : `${verb} administrative resource`;
  }

  return action
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Deduplicates redundant HTTP request logs against semantic audit events
 * using correlation_reference first, then 1-to-1 route-to-semantic matching
 * within a tight request execution window (<= 5s) for the same actor.
 */
function deduplicateRecentAdminLogs(logs = [], limit = 10) {
  const semanticLogs = [];
  const httpLogs = [];

  for (const log of logs) {
    if (isHttpRequestLog(log.action)) {
      httpLogs.push(log);
    } else {
      semanticLogs.push(log);
    }
  }

  const matchedSemanticIndexes = new Set();
  const excludedHttpIds = new Set();

  for (let i = 0; i < httpLogs.length; i += 1) {
    const httpLog = httpLogs[i];
    const httpTime = httpLog.logged_at ? new Date(httpLog.logged_at).getTime() : NaN;
    const mapping = HTTP_TO_SEMANTIC_ACTIONS.find((m) => m.pattern.test(httpLog.action || ""));

    const matchIndex = semanticLogs.findIndex((semLog, idx) => {
      if (matchedSemanticIndexes.has(idx)) return false;

      if (
        httpLog.correlation_reference &&
        semLog.correlation_reference &&
        httpLog.correlation_reference === semLog.correlation_reference
      ) {
        return true;
      }

      const sameActor =
        String(httpLog.actor_id || "") === String(semLog.actor_id || "");
      const semTime = semLog.logged_at ? new Date(semLog.logged_at).getTime() : NaN;
      const withinRequestWindow =
        !Number.isNaN(httpTime) &&
        !Number.isNaN(semTime) &&
        Math.abs(httpTime - semTime) <= 5000;

      if (!withinRequestWindow || !sameActor) return false;

      if (mapping && mapping.semanticActions.includes(semLog.action)) {
        return true;
      }

      if (
        httpLog.resource_id &&
        semLog.resource_id &&
        String(httpLog.resource_id) === String(semLog.resource_id)
      ) {
        return true;
      }

      return false;
    });

    if (matchIndex !== -1) {
      matchedSemanticIndexes.add(matchIndex);
      excludedHttpIds.add(httpLog._id ? String(httpLog._id) : `http-${i}`);
    }
  }

  const combined = [];
  let httpIdx = 0;
  for (const log of logs) {
    if (isHttpRequestLog(log.action)) {
      const key = log._id ? String(log._id) : `http-${httpIdx}`;
      httpIdx += 1;
      if (excludedHttpIds.has(key)) continue;
    }

    combined.push({
      ...(typeof log.toObject === "function" ? log.toObject() : log),
      description: formatAuditDescription(log)
    });

    if (combined.length >= limit) break;
  }

  return combined;
}

function getDefaultDeps(deps = {}) {
  return {
    User: deps.User || User,
    Provider: deps.Provider || Provider,
    Service: deps.Service || Service,
    ServiceCategory: deps.ServiceCategory || ServiceCategory,
    listBookings: deps.listBookings || bookingService.listBookings,
    countPaymentAttention: deps.countPaymentAttention || countTransactionsNeedingAttention,
    Payout: deps.Payout || Payout,
    Dispute: deps.Dispute || Dispute,
    AuditLog: deps.AuditLog || AuditLog
  };
}

const REPORT_TIME_ZONE = "Asia/Colombo";
const REPORT_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: REPORT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

function getReportingPeriod(period, now) {
  const days = period === "all" ? 0 : Number.parseInt(period, 10);
  let from = null;
  if (days) {
    const today = REPORT_DAY.format(now);
    from = new Date(`${today}T00:00:00+05:30`);
    from.setUTCDate(from.getUTCDate() - days + 1);
  }
  return { key: period, from, to: now, timeZone: REPORT_TIME_ZONE };
}

async function summarizeBookings(listBookings, actor, period) {
  const counts = Object.fromEntries(Object.values(BOOKING_STATUSES).map((status) => [status, 0]));
  const trend = new Map();
  const recentBookings = [];
  if (period.from) {
    for (const day = new Date(period.from); day <= period.to; day.setUTCDate(day.getUTCDate() + 1)) {
      trend.set(REPORT_DAY.format(day), 0);
    }
  }

  let totalPages = 1;
  let totalBookings = 0;
  for (let page = 1; page <= totalPages; page += 1) {
    const { items, pagination } = await listBookings(actor, {
      page,
      limit: 50,
      from: period.from,
      to: period.to
    });
    totalPages = pagination.total_pages;
    totalBookings += items.length;

    for (const booking of items) {
      if (Object.hasOwn(counts, booking.booking_status)) counts[booking.booking_status] += 1;
      const requestedAt = new Date(booking.requested_at);
      if (!Number.isNaN(requestedAt.getTime())) {
        const day = REPORT_DAY.format(requestedAt);
        const bucket = period.from ? day : day.slice(0, 7);
        trend.set(bucket, (trend.get(bucket) ?? 0) + 1);
      }
      if (recentBookings.length < 5) {
        const { id, booking_reference, booking_status, customer_id, service_id, requested_at, total_amount, currency } = booking;
        recentBookings.push({
          id, booking_reference, booking_status, customer_id, service_id, requested_at, total_amount, currency,
          customer_name: booking.customer?.name ?? booking.customer_name ?? null,
          service_name: booking.service?.name ?? booking.service_name ?? null,
          provider_name: booking.provider?.name ?? booking.provider_name ?? null
        });
      }
    }
  }

  return {
    bookings: {
      totalBookings,
      activeBookings: counts[BOOKING_STATUSES.REQUESTED] + counts[BOOKING_STATUSES.ACCEPTED] +
        counts[BOOKING_STATUSES.CONFIRMED] + counts[BOOKING_STATUSES.IN_PROGRESS],
      completedBookings: counts[BOOKING_STATUSES.COMPLETED]
    },
    bookingStatusBreakdown: Object.entries(counts).map(([status, count]) => ({ status, count })),
    bookingTrend: Array.from(trend).sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
    recentBookings
  };
}

/**
 * Aggregates operational KPIs, action-required queues, and recent admin activity
 * for the Administrator Dashboard (FR-ADM-001, FR-ADM-010).
 *
 * @param {object} [deps]
 */
async function getDashboardSummary(deps, { period = "all", now = new Date(), actor = { type: "admin" } } = {}) {
  const reportingPeriod = getReportingPeriod(period, now);
  const {
    User: UserModel,
    Provider: ProviderModel,
    Service: ServiceModel,
    ServiceCategory: CategoryModel,
    listBookings,
    countPaymentAttention,
    Payout: PayoutModel,
    Dispute: DisputeModel,
    AuditLog: AuditModel
  } = getDefaultDeps(deps);

  const [
    totalCustomers,
    totalProviders,
    activeProviders,
    suspendedUsers,
    pendingProviderVerifications,
    providersNotSubmitted,
    providersUnderReviewWithoutDocuments,
    activeServices,
    inactiveServices,
    activeCategories,
    bookingSummary,
    failedOrPendingPayments,
    pendingPayouts,
    openDisputes,
    rawAuditLogs
  ] = await Promise.all([
    UserModel.countDocuments({ user_role: USER_ROLES.CUSTOMER }),
    UserModel.countDocuments({ user_role: USER_ROLES.PROVIDER }),
    ProviderModel.countDocuments({ account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE }),
    UserModel.countDocuments({ account_status: USER_STATUSES.SUSPENDED }),
    ProviderModel.countDocuments({
      "verification_documents.0": { $exists: true },
      verification_status: {
        $in: [
          PROVIDER_VERIFICATION_STATUSES.PENDING,
          PROVIDER_VERIFICATION_STATUSES.UNDER_REVIEW
        ]
      }
    }),
    ProviderModel.countDocuments({
      verification_status: PROVIDER_VERIFICATION_STATUSES.PENDING,
      "verification_documents.0": { $exists: false }
    }),
    ProviderModel.countDocuments({
      verification_status: PROVIDER_VERIFICATION_STATUSES.UNDER_REVIEW,
      "verification_documents.0": { $exists: false }
    }),
    ServiceModel.countDocuments({ status: SERVICE_STATUSES.ACTIVE }),
    ServiceModel.countDocuments({ status: { $ne: SERVICE_STATUSES.ACTIVE } }),
    CategoryModel.countDocuments({ status: CATEGORY_STATUSES.ACTIVE }),
    summarizeBookings(listBookings, actor, reportingPeriod),
    countPaymentAttention(),
    PayoutModel.countDocuments({
      payout_status: {
        $in: [
          PAYOUT_STATUSES.PENDING,
          PAYOUT_STATUSES.AWAITING_APPROVAL,
          PAYOUT_STATUSES.REQUIRES_REVIEW
        ]
      }
    }),
    DisputeModel.countDocuments({
      dispute_status: {
        $in: [
          DISPUTE_STATUSES.SUBMITTED,
          DISPUTE_STATUSES.UNDER_REVIEW,
          DISPUTE_STATUSES.IN_INVESTIGATION,
          DISPUTE_STATUSES.ESCALATED
        ]
      }
    }),
    AuditModel.find({
      event_type: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
      action: { $not: /^GET\s+/i },
      ...(reportingPeriod.from && { logged_at: { $gte: reportingPeriod.from, $lte: reportingPeriod.to } })
    })
      .select(
        "action event_type resource_type resource_id correlation_reference actor_id actor_role outcome logged_at"
      )
      .sort({ logged_at: -1 })
      .limit(50)
  ]);

  const recentAuditLogs = deduplicateRecentAdminLogs(rawAuditLogs, 10);

  return {
    users: {
      totalCustomers,
      totalProviders,
      activeProviders,
      suspendedUsers,
      pendingProviderVerifications
    },
    services: {
      activeServices,
      inactiveServices,
      activeCategories
    },
    period: reportingPeriod,
    providerVerification: {
      notSubmitted: providersNotSubmitted,
      underReviewWithoutDocuments: providersUnderReviewWithoutDocuments
    },
    ...bookingSummary,
    actionRequired: {
      pendingProviderVerifications,
      failedOrPendingPayments,
      pendingPayouts,
      openDisputes
    },
    recentAuditLogs
  };
}

module.exports = {
  getDashboardSummary,
  deduplicateRecentAdminLogs,
  formatAuditDescription
};
