const { AppError } = require("./authUtils");

// The shared AuditLog schema belongs to another dev, so each logical field is mapped to the first
// matching path in the real schema. If the schema does not fit, the write fails with a clear
// AUDIT_LOG_SCHEMA_MISMATCH error that lists the offending paths (fix the candidates below).
const CANDIDATES = {
  actor: ["actor_id", "user_id", "performed_by", "admin_id", "actor"],
  action: ["action", "event_name", "activity", "event"],
  entityType: ["entity_type", "resource_type", "target_type", "target_model"],
  entityId: ["entity_id", "resource_id", "target_id"],
  eventType: ["event_type", "category", "log_type"],
  outcome: ["outcome", "result"],
  details: ["details", "metadata", "changes", "context", "payload", "description"]
};

const pathFor = (schema, logical) => CANDIDATES[logical].find((name) => schema.path(name));

function coerce(schemaType, value) {
  if (value === undefined || value === null) return value;
  const isPlainObject = typeof value === "object" && !(value instanceof Date) && !value._bsontype;
  if (schemaType.instance === "String" && isPlainObject) return JSON.stringify(value);
  const allowed = schemaType.enumValues;
  if (Array.isArray(allowed) && allowed.length && typeof value === "string" && !allowed.includes(value)) {
    return allowed.find((v) => String(v).toLowerCase() === value.toLowerCase()) ?? value;
  }
  return value;
}

// entry: { actorId, action, entityType, entityId, eventType, outcome, details }
// Pass the transaction session so the audit row is committed (or rolled back) with the status change.
async function writeAuditLog(AuditLogModel, entry, session) {
  const schema = AuditLogModel.schema;
  const data = {};
  const put = (logical, value) => {
    const key = pathFor(schema, logical);
    if (key) data[key] = coerce(schema.path(key), value);
  };
  put("actor", entry.actorId);
  put("action", entry.action);
  put("entityType", entry.entityType);
  put("entityId", entry.entityId);
  put("eventType", entry.eventType);
  put("outcome", entry.outcome);
  put("details", entry.details);

  try {
    await new AuditLogModel(data).save({ session });
  } catch (err) {
    if (err?.name === "ValidationError") {
      throw new AppError(
        `Audit log schema mismatch (${Object.keys(err.errors).join(", ")}). Check the field mapping in src/utils/auditLogWriter.js.`,
        500,
        "AUDIT_LOG_SCHEMA_MISMATCH"
      );
    }
    throw err;
  }
}

module.exports = { writeAuditLog };