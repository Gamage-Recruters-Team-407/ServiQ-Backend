const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { listAuditLogsQuerySchema } = require("../src/validators/admin.validator");
const {
  buildAuditLogFilter,
  classifyAuditEvent,
  listAuditLogs
} = require("../src/services/adminAuditLog.service");
const {
  recordAuditLog,
  sanitizeAuditState,
  resolveEventType
} = require("../src/utils/auditLogger");
const { authorizeRoles } = require("../src/middlewares/authMiddleware");
const { AUDIT_EVENT_TYPES, AUDIT_OUTCOMES, USER_ROLES } = require("../src/constants/enums");

function makeAuditModelMock(records = []) {
  const calls = [];
  return {
    calls,
    find(filter) {
      calls.push({ method: "find", filter });
      return {
        populate() {
          return this;
        },
        sort() {
          return this;
        },
        skip() {
          return this;
        },
        limit() {
          return this;
        },
        async lean() {
          return records;
        }
      };
    },
    async countDocuments(filter) {
      if (JSON.stringify(filter).includes(`"outcome":"${AUDIT_OUTCOMES.SUCCESS}"`)) {
        return records.filter((r) => r.outcome === AUDIT_OUTCOMES.SUCCESS).length;
      }
      if (JSON.stringify(filter).includes(`"outcome":"${AUDIT_OUTCOMES.FAILURE}"`)) {
        return records.filter((r) => r.outcome === AUDIT_OUTCOMES.FAILURE).length;
      }
      if (JSON.stringify(filter).includes(`"outcome":"${AUDIT_OUTCOMES.DENIED}"`)) {
        return records.filter((r) => r.outcome === AUDIT_OUTCOMES.DENIED).length;
      }
      return records.length;
    }
  };
}

function makeUserModelMock(users = []) {
  const calls = [];
  return {
    calls,
    find(filter) {
      calls.push(filter);
      return {
        select() {
          return this;
        },
        limit() {
          return this;
        },
        async lean() {
          return users;
        }
      };
    }
  };
}

describe("Admin Audit Logs Compliance & Service", () => {
  it("validates query defaults including classification and rejects invalid values", () => {
    const parsed = listAuditLogsQuerySchema.parse({});
    assert.equal(parsed.page, 1);
    assert.equal(parsed.limit, 20);
    assert.equal(parsed.sortOrder, "desc");
    assert.equal(parsed.classification, "all");

    assert.equal(listAuditLogsQuerySchema.safeParse({ outcome: "UNKNOWN" }).success, false);
    assert.equal(listAuditLogsQuerySchema.safeParse({ classification: "other" }).success, false);
  });

  it("reclassifies routine successful GETs out of Administrative Audit while keeping denied GETs", () => {
    assert.equal(
      resolveEventType(AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT, "GET /api/admin/users", AUDIT_OUTCOMES.SUCCESS),
      AUDIT_EVENT_TYPES.APPLICATION
    );
    assert.equal(
      resolveEventType(AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT, "GET /api/admin/users", AUDIT_OUTCOMES.DENIED),
      AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT
    );
    assert.deepEqual(
      classifyAuditEvent({ action: "GET /api/admin/users", outcome: AUDIT_OUTCOMES.SUCCESS }),
      { is_routine_read: true, classification: "Routine Read" }
    );
    assert.deepEqual(
      classifyAuditEvent({ action: "UPDATE_USER_STATUS", outcome: AUDIT_OUTCOMES.SUCCESS }),
      { is_routine_read: false, classification: "Significant Event" }
    );
  });

  it("redacts sensitive keys in audit state snapshots while preserving reason", () => {
    const sanitized = sanitizeAuditState({
      account_status: "Suspended",
      reason: "Policy violation",
      password: "plain-password",
      nested: { refreshToken: "secret-token", note: "safe" }
    });
    assert.equal(sanitized.account_status, "Suspended");
    assert.equal(sanitized.reason, "Policy violation");
    assert.equal(sanitized.password, "[REDACTED]");
    assert.equal(sanitized.nested.refreshToken, "[REDACTED]");
    assert.equal(sanitized.nested.note, "safe");
  });

  it("prevents duplicate audit records when correlation_reference + action already exists", async () => {
    let createdCount = 0;
    const existingDoc = { _id: "existing-1", correlation_reference: "req-dup", action: "UPDATE_USER_STATUS" };
    const AuditModel = {
      findOne() {
        return {
          async lean() {
            return existingDoc;
          }
        };
      },
      async create() {
        createdCount += 1;
        return {};
      }
    };

    const result = await recordAuditLog(
      {
        action: "UPDATE_USER_STATUS",
        resourceType: "User",
        resourceId: "u1",
        correlationReference: "req-dup"
      },
      AuditModel
    );

    assert.equal(result._id, "existing-1");
    assert.equal(createdCount, 0);
  });

  it("appends the status audit record through the transaction session", async () => {
    const session = {};
    const log = await recordAuditLog({
      session, correlationReference: "request-1", action: "UPDATE_SERVICE_STATUS",
      resourceType: "Service", resourceId: "service-1", newState: { status: "Inactive" }
    }, {
      findOne() { throw new Error("Transactional writes must not skip a new status change"); },
      async create(entries, options) {
        assert.equal(options.session, session);
        assert.equal(entries.length, 1);
        return entries;
      }
    });
    assert.equal(log.new_state.status, "Inactive");
  });

  it("builds filter with classification, actor IDs, correlation_reference, date range, and escaped search", () => {
    const filter = buildAuditLogFilter({
      event_type: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
      outcome: AUDIT_OUTCOMES.SUCCESS,
      classification: "significant",
      correlation_reference: "req-77",
      resource_type: "User",
      search: "admin@serviq.lk",
      matchedActorIds: ["507f1f77bcf86cd799439011"],
      startDate: new Date("2026-12-01T00:00:00.000Z"),
      endDate: new Date("2026-12-02T00:00:00.000Z")
    });

    assert.ok(Array.isArray(filter.$and));
    const searchCond = filter.$and.find(
      (c) => Array.isArray(c.$or) && c.$or.some((clause) => clause.actor_id)
    );
    assert.ok(searchCond, "Expected actor_id $in clause in search filter");
  });

  it("excludes successful routine AI operations only from the significant view", () => {
    const event_type = AUDIT_EVENT_TYPES.AI_OPERATIONAL;
    const significant = buildAuditLogFilter({ event_type, classification: "significant" });
    const aiExclusion = significant.$and.find((condition) => condition.$nor).$nor[1];
    assert.deepEqual(aiExclusion, {
      event_type,
      action: { $in: ["AI_SEARCH_EXECUTED", "AI_RECOMMENDATIONS_FETCHED", "AI_ASSISTANT_REPLIED"] },
      outcome: AUDIT_OUTCOMES.SUCCESS
    });
    assert.deepEqual(buildAuditLogFilter({ event_type, classification: "all" }), { event_type });

    const action = "AI_SEARCH_EXECUTED";
    assert.equal(classifyAuditEvent({ action, event_type, outcome: AUDIT_OUTCOMES.SUCCESS }).classification, "Routine AI Operation");
    assert.equal(classifyAuditEvent({ action, event_type, outcome: AUDIT_OUTCOMES.FAILURE }).classification, "Significant Event");
    assert.equal(classifyAuditEvent({ action: "AI_SEARCH_BLOCKED", event_type, outcome: AUDIT_OUTCOMES.DENIED }).classification, "Significant Event");
  });

  it("returns classified audit trail with sanitized state, extracted reason, and Viewed description for GETs", async () => {
    const sampleRecords = [
      {
        _id: "log-1",
        actor_id: {
          _id: "admin-1",
          first_name: "Thiwanka",
          last_name: "Admin",
          email: "admin@serviq.lk",
          user_role: "Administrator"
        },
        actor_role: "Administrator",
        event_type: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
        action: "UPDATE_USER_STATUS",
        resource_type: "User",
        resource_id: "user-9",
        outcome: AUDIT_OUTCOMES.SUCCESS,
        previous_state: { account_status: "Active", password: "leak" },
        new_state: { account_status: "Suspended", reason: "Repeated violations" },
        correlation_reference: "req-123",
        logged_at: "2026-12-02T04:00:00.000Z"
      },
      {
        _id: "log-2",
        actor_id: null,
        actor_role: "Administrator",
        event_type: AUDIT_EVENT_TYPES.APPLICATION,
        action: "GET /api/admin/users",
        resource_type: "AdminRoute",
        resource_id: null,
        outcome: AUDIT_OUTCOMES.SUCCESS,
        previous_state: null,
        new_state: null,
        correlation_reference: "req-124",
        logged_at: "2026-12-02T04:01:00.000Z"
      }
    ];

    const AuditModel = makeAuditModelMock(sampleRecords);
    const UserModel = makeUserModelMock([{ _id: "admin-1" }]);
    const result = await listAuditLogs(
      { search: "Thiwanka", page: 1, limit: 20 },
      { AuditModel, UserModel }
    );

    assert.equal(UserModel.calls.length, 1);
    assert.equal(result.logs.length, 2);
    assert.equal(result.logs[0].description, "Updated user account status");
    assert.equal(result.logs[0].classification, "Significant Event");
    assert.equal(result.logs[0].reason, "Repeated violations");
    assert.equal(result.logs[0].source_component, "Admin User & Provider Controls");
    assert.equal(result.logs[0].previous_state.password, "[REDACTED]");
    assert.equal(result.logs[1].description, "Viewed users");
    assert.equal(result.logs[1].classification, "Routine Read");
    assert.equal(result.logs[1].source_component, "Admin User & Provider Controls");
  });

  it("reuses existing request correlation ID and generates one when missing on req", async () => {
    const createdDocs = [];
    const AuditModel = {
      async create(doc) {
        createdDocs.push(doc);
        return doc;
      }
    };

    const reqWithHeader = { headers: { "x-correlation-id": "corr-from-header" }, user: { id: "u1" } };
    await recordAuditLog(
      { req: reqWithHeader, action: "UPDATE_USER_STATUS", resourceType: "User", resourceId: "u2" },
      AuditModel
    );
    assert.equal(createdDocs[0].correlation_reference, "corr-from-header");

    const reqWithoutHeader = { headers: {}, user: { id: "u1" } };
    await recordAuditLog(
      { req: reqWithoutHeader, action: "UPDATE_USER_STATUS", resourceType: "User", resourceId: "u3" },
      AuditModel
    );
    await recordAuditLog(
      { req: reqWithoutHeader, action: "REVIEW_PROVIDER_VERIFICATION", resourceType: "Provider", resourceId: "p1" },
      AuditModel
    );
    assert.ok(createdDocs[1].correlation_reference);
    assert.equal(createdDocs[1].correlation_reference, createdDocs[2].correlation_reference);
  });

  it("enforces Administrator role authorization via authorizeRoles middleware", () => {
    const middleware = authorizeRoles(USER_ROLES.ADMIN);
    let nextArg = null;
    middleware({ user: { user_role: USER_ROLES.CUSTOMER } }, {}, (err) => {
      nextArg = err;
    });
    assert.ok(nextArg);
    assert.equal(nextArg.statusCode, 403);

    let allowed = false;
    middleware({ user: { user_role: USER_ROLES.ADMIN } }, {}, (err) => {
      allowed = !err;
    });
    assert.equal(allowed, true);
  });
});
