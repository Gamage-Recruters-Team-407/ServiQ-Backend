const AuditLog = require("../models/AuditLog");
const { AUDIT_EVENT_TYPES, AUDIT_OUTCOMES } = require("../constants/enums");

/**
 * Writes an audit record. A failure to write the audit log is reported to the
 * console but never breaks the business operation that already succeeded.
 */
const writeAudit = async ({
  req,
  eventType = AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
  action,
  resourceType,
  resourceId,
  outcome = AUDIT_OUTCOMES.SUCCESS,
  previousState = null,
  newState = null
}) => {
  try {
    await AuditLog.create({
      actor_id: req?.user?.id || null,
      actor_role: req?.user?.role || null,
      event_type: eventType,
      action,
      resource_type: resourceType,
      resource_id: resourceId ? String(resourceId) : null,
      outcome,
      previous_state: previousState,
      new_state: newState,
      ip_address: req?.ip || null,
      user_agent: req?.get ? req.get("user-agent") : null
    });
  } catch (error) {
    console.error("Audit log write failed:", error.message);
  }
};

module.exports = { writeAudit };
