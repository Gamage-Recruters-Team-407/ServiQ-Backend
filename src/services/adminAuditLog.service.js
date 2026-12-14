const AuditLog = require("../models/AuditLog");
const User = require("../models/User");
const { AUDIT_EVENT_TYPES, AUDIT_OUTCOMES } = require("../constants/enums");
const { formatAuditDescription } = require("./adminDashboard.service");
const { sanitizeAuditState } = require("../utils/auditLogger");

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;
const ROUTINE_GET_REGEX = /^GET\s+/i;
const ROUTINE_AI_ACTIONS = ["AI_SEARCH_EXECUTED", "AI_RECOMMENDATIONS_FETCHED", "AI_ASSISTANT_REPLIED"];

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRoutineGetLog(log = {}) {
  return (
    ROUTINE_GET_REGEX.test(String(log.action || "").trim()) &&
    log.outcome === AUDIT_OUTCOMES.SUCCESS
  );
}

function classifyAuditEvent(log = {}) {
  const routine = isRoutineGetLog(log);
  const routineAI = log.event_type === AUDIT_EVENT_TYPES.AI_OPERATIONAL &&
    log.outcome === AUDIT_OUTCOMES.SUCCESS && ROUTINE_AI_ACTIONS.includes(log.action);
  return {
    is_routine_read: routine,
    classification: routine ? "Routine Read" : routineAI ? "Routine AI Operation" : "Significant Event"
  };
}

function deriveSourceComponent(log = {}) {
  if (log.source_component) return log.source_component;
  const action = String(log.action || "").trim();
  const resource = String(log.resource_type || "").trim();

  if (/UPDATE_USER_STATUS|REVIEW_PROVIDER_VERIFICATION|\/api\/admin\/(users|providers)/i.test(action)) {
    return "Admin User & Provider Controls";
  }
  if (/UPDATE_SERVICE_STATUS|UPDATE_CATEGORY_STATUS|\/api\/admin\/(services|categories)/i.test(action)) {
    return "Admin Service Oversight";
  }
  if (/UPDATE_PLATFORM_SETTINGS|\/api\/admin\/settings/i.test(action)) {
    return "Platform Settings";
  }
  if (/\/api\/admin\/dashboard/i.test(action)) {
    return "Admin Operational Dashboard";
  }
  if (/\/api\/admin\/audit-logs/i.test(action)) {
    return "Admin Audit Logs";
  }
  if (log.event_type === "Authentication and Security") {
    return "Authentication & Security";
  }
  if (log.event_type === "Transaction") {
    return "Payments & Transactions";
  }
  if (resource) {
    return `${resource} Module`;
  }
  return null;
}

function buildAuditLogFilter({
  search,
  event_type,
  outcome,
  classification = "all",
  correlation_reference,
  resource_type,
  actor_id,
  startDate,
  endDate,
  matchedActorIds = []
} = {}) {
  const conditions = [];

  if (event_type) conditions.push({ event_type });
  if (outcome) conditions.push({ outcome });
  if (actor_id) conditions.push({ actor_id });

  if (correlation_reference) {
    conditions.push({
      correlation_reference: new RegExp(escapeRegex(correlation_reference), "i")
    });
  }

  if (resource_type) {
    conditions.push({
      resource_type: new RegExp(`^${escapeRegex(resource_type)}$`, "i")
    });
  }

  if (classification === "routine") {
    conditions.push({
      action: ROUTINE_GET_REGEX,
      outcome: AUDIT_OUTCOMES.SUCCESS
    });
  } else if (classification === "significant") {
    conditions.push({
      $nor: [
        { action: ROUTINE_GET_REGEX, outcome: AUDIT_OUTCOMES.SUCCESS },
        {
          event_type: AUDIT_EVENT_TYPES.AI_OPERATIONAL,
          action: { $in: ROUTINE_AI_ACTIONS },
          outcome: AUDIT_OUTCOMES.SUCCESS
        }
      ]
    });
  }

  if (startDate || endDate) {
    const loggedAtRange = {};
    if (startDate) loggedAtRange.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      // Include the entire end day when a date-only value (midnight UTC) is passed
      if (
        end.getUTCHours() === 0 &&
        end.getUTCMinutes() === 0 &&
        end.getUTCSeconds() === 0 &&
        end.getUTCMilliseconds() === 0
      ) {
        end.setUTCHours(23, 59, 59, 999);
      }
      loggedAtRange.$lte = end;
    }
    conditions.push({ logged_at: loggedAtRange });
  }

  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    const searchOr = [
      { action: regex },
      { resource_type: regex },
      { resource_id: regex },
      { correlation_reference: regex },
      { actor_role: regex },
      { ip_address: regex }
    ];

    if (OBJECT_ID_REGEX.test(search.trim())) {
      searchOr.push({ actor_id: search.trim() });
    }
    if (Array.isArray(matchedActorIds) && matchedActorIds.length > 0) {
      searchOr.push({ actor_id: { $in: matchedActorIds } });
    }

    conditions.push({ $or: searchOr });
  }

  if (conditions.length === 0) return {};
  if (conditions.length === 1) return conditions[0];
  return { $and: conditions };
}

/**
 * Lists the full, unmodified audit trail with filtering and pagination.
 * Strictly read-only (NFR-AUD-001 through NFR-AUD-004).
 */
async function listAuditLogs(
  query = {},
  { AuditModel = AuditLog, UserModel = User } = {}
) {
  const {
    page = 1,
    limit = 20,
    sortOrder = "desc",
    search
  } = query;

  let matchedActorIds = [];
  if (search && UserModel && typeof UserModel.find === "function") {
    const userRegex = new RegExp(escapeRegex(search), "i");
    const matchedUsers = await UserModel.find({
      $or: [
        { first_name: userRegex },
        { last_name: userRegex },
        { email: userRegex }
      ]
    })
      .select("_id")
      .limit(50)
      .lean();
    matchedActorIds = matchedUsers.map((u) => u._id);
  }

  const filter = buildAuditLogFilter({ ...query, matchedActorIds });
  const skip = (page - 1) * limit;
  const sortDirection = sortOrder === "asc" ? 1 : -1;

  const combineOutcomeFilter = (targetOutcome) => {
    if (Object.keys(filter).length === 0) return { outcome: targetOutcome };
    return { $and: [filter, { outcome: targetOutcome }] };
  };

  const [rawLogs, total, successCount, failureCount, deniedCount] = await Promise.all([
    AuditModel.find(filter)
      .populate("actor_id", "first_name last_name email user_role")
      .sort({ logged_at: sortDirection, _id: sortDirection })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditModel.countDocuments(filter),
    AuditModel.countDocuments(combineOutcomeFilter(AUDIT_OUTCOMES.SUCCESS)),
    AuditModel.countDocuments(combineOutcomeFilter(AUDIT_OUTCOMES.FAILURE)),
    AuditModel.countDocuments(combineOutcomeFilter(AUDIT_OUTCOMES.DENIED))
  ]);

  const logs = rawLogs.map((log) => {
    const actor =
      log.actor_id && typeof log.actor_id === "object" && log.actor_id._id
        ? {
            id: log.actor_id._id,
            name:
              `${log.actor_id.first_name || ""} ${log.actor_id.last_name || ""}`.trim() ||
              log.actor_id.email ||
              "User",
            email: log.actor_id.email || null,
            role: log.actor_id.user_role || log.actor_role || null
          }
        : {
            id: log.actor_id || null,
            name: log.actor_role || "System",
            email: null,
            role: log.actor_role || null
          };

    const sanitizedPreviousState = sanitizeAuditState(log.previous_state);
    const sanitizedNewState = sanitizeAuditState(log.new_state);
    const reason =
      (sanitizedNewState && typeof sanitizedNewState === "object" && sanitizedNewState.reason) ||
      (sanitizedPreviousState && typeof sanitizedPreviousState === "object" && sanitizedPreviousState.reason) ||
      null;

    return {
      ...log,
      previous_state: sanitizedPreviousState,
      new_state: sanitizedNewState,
      reason,
      actor,
      source_component: deriveSourceComponent(log),
      description: formatAuditDescription(log),
      ...classifyAuditEvent(log)
    };
  });

  return {
    logs,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit))
    },
    summary: {
      total,
      successCount,
      failureCount,
      deniedCount
    }
  };
}

module.exports = {
  buildAuditLogFilter,
  classifyAuditEvent,
  isRoutineGetLog,
  listAuditLogs
};
