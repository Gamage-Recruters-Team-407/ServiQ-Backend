const crypto = require("crypto");
const AuditLog = require("../models/AuditLog");
const { AUDIT_EVENT_TYPES, AUDIT_OUTCOMES } = require("../constants/enums");

const SENSITIVE_KEY_REGEX =
  /^(password|passwordhash|pass|token|accesstoken|refreshtoken|resettoken|secret|jwt|otp|cvv|cardnumber|apikey|smtp_pass)$/i;

/**
 * Recursively redacts sensitive keys from audit state snapshots (NFR-AUD-003).
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function sanitizeAuditState(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditState(item));
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === "object") {
    const sanitized = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_REGEX.test(key)) {
        sanitized[key] = "[REDACTED]";
      } else {
        sanitized[key] = sanitizeAuditState(val);
      }
    }
    return sanitized;
  }
  return value;
}

/**
 * Normalizes eventType so routine successful GET reads are not misclassified
 * as Administrative Audit events (SRS §31).
 */
function resolveEventType(eventType, action = "", outcome = AUDIT_OUTCOMES.SUCCESS) {
  const isRoutineGet = /^GET\s+/i.test(String(action).trim()) && outcome === AUDIT_OUTCOMES.SUCCESS;
  if (isRoutineGet && eventType === AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT) {
    return AUDIT_EVENT_TYPES.APPLICATION;
  }
  return eventType;
}

/**
 * Records an immutable audit trail entry for administrative and security-sensitive actions.
 * Prevents duplicate entries for the same correlation reference and action when possible.
 */
async function recordAuditLog(params, AuditModel = AuditLog) {
  const {
    req,
    actorId,
    actorRole,
    eventType = AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
    action,
    resourceType,
    resourceId = null,
    previousState = null,
    newState = null,
    reason = null,
    outcome = AUDIT_OUTCOMES.SUCCESS,
    correlationReference = null,
    errorReference = null,
    session
  } = params;

  const resolvedActorId = actorId ?? req?.user?.id ?? req?.user?._id ?? null;
  const resolvedActorRole = actorRole ?? req?.user?.user_role ?? req?.user?.role ?? null;
  let resolvedCorrelationRef =
    correlationReference ??
    req?.correlationId ??
    req?.requestId ??
    req?.headers?.["x-correlation-id"] ??
    req?.headers?.["x-request-id"] ??
    null;

  if (!resolvedCorrelationRef && req) {
    resolvedCorrelationRef =
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    req.correlationId = resolvedCorrelationRef;
  }
  const ipAddress = req?.ip || req?.headers?.["x-forwarded-for"] || null;
  const userAgent = req?.headers?.["user-agent"] || null;
  const normalizedResourceId = resourceId ? String(resourceId) : null;
  const resolvedEventType = resolveEventType(eventType, action, outcome);

  const sanitizedPrev = sanitizeAuditState(previousState);
  let sanitizedNew = sanitizeAuditState(newState);
  if (reason && (sanitizedNew === null || (typeof sanitizedNew === "object" && !Array.isArray(sanitizedNew) && !sanitizedNew.reason))) {
    sanitizedNew = { ...(sanitizedNew && typeof sanitizedNew === "object" ? sanitizedNew : {}), reason };
  }

  // Prevent unintended duplicate audit records for the same correlated request & action
  if (!session && resolvedCorrelationRef && typeof AuditModel.findOne === "function") {
    const existing = await AuditModel.findOne({
      correlation_reference: resolvedCorrelationRef,
      action,
      resource_type: resourceType,
      resource_id: normalizedResourceId
    }).lean?.() ?? await AuditModel.findOne({
      correlation_reference: resolvedCorrelationRef,
      action,
      resource_type: resourceType,
      resource_id: normalizedResourceId
    });
    if (existing) {
      return existing;
    }
  }

  const entry = {
    actor_id: resolvedActorId,
    actor_role: resolvedActorRole,
    event_type: resolvedEventType,
    action,
    resource_type: resourceType,
    resource_id: normalizedResourceId,
    outcome,
    previous_state: sanitizedPrev,
    new_state: sanitizedNew,
    correlation_reference: resolvedCorrelationRef,
    error_reference: errorReference,
    ip_address: ipAddress,
    user_agent: userAgent,
    logged_at: new Date()
  };
  if (session) {
    const [log] = await AuditModel.create([entry], { session });
    return log;
  }
  return AuditModel.create(entry);
}

module.exports = { recordAuditLog, sanitizeAuditState, resolveEventType };
