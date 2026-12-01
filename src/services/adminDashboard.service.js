const User = require("../models/User");
const Provider = require("../models/Provider");
const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const Booking = require("../models/Booking");
const Payment = require("../models/Payment");
const Payout = require("../models/Payout");
const Dispute = require("../models/Dispute");
const AuditLog = require("../models/AuditLog");
const {
  USER_ROLES,
  USER_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  BOOKING_STATUSES,
  PAYMENT_STATUSES,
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
    const verbMap = { POST: "Created", PATCH: "Updated", PUT: "Updated", DELETE: "Deleted" };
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
    Booking: deps.Booking || Booking,
    Payment: deps.Payment || Payment,
    Payout: deps.Payout || Payout,
    Dispute: deps.Dispute || Dispute,
    AuditLog: deps.AuditLog || AuditLog
  };
}

/**
 * Aggregates operational KPIs, action-required queues, and recent admin activity
 * for the Administrator Dashboard (FR-ADM-001, FR-ADM-010).
 *
 * @param {object} [deps]
 */
async function getDashboardSummary(deps) {
  const {
    User: UserModel,
    Provider: ProviderModel,
    Service: ServiceModel,
    ServiceCategory: CategoryModel,
    Booking: BookingModel,
    Payment: PaymentModel,
    Payout: PayoutModel,
    Dispute: DisputeModel,
    AuditLog: AuditModel
  } = getDefaultDeps(deps);

  const [
    totalCustomers,
    totalProviders,
    suspendedUsers,
    pendingProviderVerifications,
    activeServices,
    inactiveServices,
    activeCategories,
    totalBookings,
    activeBookings,
    completedBookings,
    failedOrPendingPayments,
    pendingPayouts,
    openDisputes,
    rawAuditLogs
  ] = await Promise.all([
    UserModel.countDocuments({ user_role: USER_ROLES.CUSTOMER }),
    UserModel.countDocuments({ user_role: USER_ROLES.PROVIDER }),
    UserModel.countDocuments({ account_status: USER_STATUSES.SUSPENDED }),
    ProviderModel.countDocuments({
      verification_status: {
        $in: [
          PROVIDER_VERIFICATION_STATUSES.PENDING,
          PROVIDER_VERIFICATION_STATUSES.UNDER_REVIEW
        ]
      }
    }),
    ServiceModel.countDocuments({ status: SERVICE_STATUSES.ACTIVE }),
    ServiceModel.countDocuments({ status: { $ne: SERVICE_STATUSES.ACTIVE } }),
    CategoryModel.countDocuments({ status: CATEGORY_STATUSES.ACTIVE }),
    BookingModel.countDocuments({}),
    BookingModel.countDocuments({
      booking_status: {
        $in: [
          BOOKING_STATUSES.REQUESTED,
          BOOKING_STATUSES.ACCEPTED,
          BOOKING_STATUSES.CONFIRMED,
          BOOKING_STATUSES.IN_PROGRESS
        ]
      }
    }),
    BookingModel.countDocuments({ booking_status: BOOKING_STATUSES.COMPLETED }),
    PaymentModel.countDocuments({
      payment_status: {
        $in: [PAYMENT_STATUSES.FAILED, PAYMENT_STATUSES.PENDING]
      }
    }),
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
      action: { $not: /^GET\s+/i }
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
      suspendedUsers,
      pendingProviderVerifications
    },
    services: {
      activeServices,
      inactiveServices,
      activeCategories
    },
    bookings: {
      totalBookings,
      activeBookings,
      completedBookings
    },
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
