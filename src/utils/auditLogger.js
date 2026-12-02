const AuditLog = require("../models/AuditLog");
const { AUDIT_EVENT_TYPES, AUDIT_OUTCOMES } = require("../constants/enums");

/**
 * Records an immutable audit trail entry for administrative and security-sensitive actions.
 *
 * @param {object} params
 * @param {import("express").Request} [params.req]
 * @param {string|null} [params.actorId]
 * @param {string|null} [params.actorRole]
 * @param {string} [params.eventType]
 * @param {string} params.action
 * @param {string} params.resourceType
 * @param {string|null} [params.resourceId]
 * @param {object|null} [params.previousState]
 * @param {object|null} [params.newState]
 * @param {string} [params.outcome]
 * @param {string|null} [params.correlationReference]
 * @param {string|null} [params.errorReference]
 * @param {typeof AuditLog} [AuditModel]
 * @returns {Promise<object>}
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
    outcome = AUDIT_OUTCOMES.SUCCESS,
    correlationReference = null,
    errorReference = null
  } = params;

  const resolvedActorId = actorId ?? req?.user?.id ?? req?.user?._id ?? null;
  const resolvedActorRole = actorRole ?? req?.user?.user_role ?? null;
  const resolvedCorrelationRef =
    correlationReference ??
    req?.correlationId ??
    req?.requestId ??
    req?.headers?.["x-correlation-id"] ??
    req?.headers?.["x-request-id"] ??
    null;
  const ipAddress = req?.ip || req?.headers?.["x-forwarded-for"] || null;
  const userAgent = req?.headers?.["user-agent"] || null;

  return AuditModel.create({
    actor_id: resolvedActorId,
    actor_role: resolvedActorRole,
    event_type: eventType,
    action,
    resource_type: resourceType,
    resource_id: resourceId ? String(resourceId) : null,
    outcome,
    previous_state: previousState,
    new_state: newState,
    correlation_reference: resolvedCorrelationRef,
    error_reference: errorReference,
    ip_address: ipAddress,
    user_agent: userAgent,
    logged_at: new Date()
  });
}

module.exports = { recordAuditLog };
