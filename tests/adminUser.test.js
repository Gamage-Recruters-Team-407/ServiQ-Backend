const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  listUsers,
  getUserDetails,
  updateUserStatus,
  reviewProviderVerification
} = require("../src/services/adminUser.service");
const { recordAuditLog } = require("../src/utils/auditLogger");
const {
  objectIdSchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema
} = require("../src/validators/admin.validator");
const {
  USER_ROLES,
  USER_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  AUDIT_EVENT_TYPES,
  AUDIT_OUTCOMES
} = require("../src/constants/enums");

describe("Admin Validators", () => {
  it("validates a valid MongoDB ObjectId and rejects invalid ones", () => {
    assert.equal(objectIdSchema.safeParse("65f1a2b3c4d5e6f7a8b9c0d1").success, true);
    assert.equal(objectIdSchema.safeParse("invalid-id").success, false);
  });

  it("applies pagination defaults to listUsersQuerySchema", () => {
    const parsed = listUsersQuerySchema.parse({});
    assert.equal(parsed.page, 1);
    assert.equal(parsed.limit, 20);
    assert.equal(parsed.sortBy, "created_at");
    assert.equal(parsed.sortOrder, "desc");
  });

  it("requires a valid status and reason >= 3 chars for updateUserStatusSchema", () => {
    assert.equal(
      updateUserStatusSchema.safeParse({
        status: USER_STATUSES.SUSPENDED,
        reason: "Policy violation"
      }).success,
      true
    );
    assert.equal(
      updateUserStatusSchema.safeParse({
        status: USER_STATUSES.SUSPENDED,
        reason: "no"
      }).success,
      false
    );
    assert.equal(
      updateUserStatusSchema.safeParse({
        status: "UNKNOWN_STATUS",
        reason: "Valid reason"
      }).success,
      false
    );
  });

  it("validates reviewProviderVerificationSchema", () => {
    assert.equal(
      reviewProviderVerificationSchema.safeParse({
        verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
        reason: "NIC and business registration verified"
      }).success,
      true
    );
  });
});

describe("Audit Logger", () => {
  it("extracts actor, IP, and user-agent from req and creates an AuditLog", async () => {
    let createdPayload = null;
    const mockAuditModel = {
      create: async (payload) => {
        createdPayload = payload;
        return { _id: "log-1", ...payload };
      }
    };

    const req = {
      user: { id: "admin-1", user_role: USER_ROLES.ADMIN },
      ip: "127.0.0.1",
      headers: { "user-agent": "node-test-agent" }
    };

    const result = await recordAuditLog(
      {
        req,
        action: "UPDATE_USER_STATUS",
        resourceType: "User",
        resourceId: "user-1",
        previousState: { account_status: "Active" },
        newState: { account_status: "Suspended" }
      },
      mockAuditModel
    );

    assert.equal(result._id, "log-1");
    assert.equal(createdPayload.actor_id, "admin-1");
    assert.equal(createdPayload.actor_role, USER_ROLES.ADMIN);
    assert.equal(createdPayload.event_type, AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT);
    assert.equal(createdPayload.outcome, AUDIT_OUTCOMES.SUCCESS);
    assert.equal(createdPayload.ip_address, "127.0.0.1");
    assert.equal(createdPayload.user_agent, "node-test-agent");
  });
});

describe("Admin User & Provider Controls Service", () => {
  it("lists users with search filter and pagination", async () => {
    let capturedFilter = null;
    const mockUserModel = {
      find: (filter) => {
        capturedFilter = filter;
        return {
          select: () => ({
            sort: () => ({
              skip: () => ({
                limit: async () => [{ _id: "u1", email: "kamal@example.com" }]
              })
            })
          })
        };
      },
      countDocuments: async () => 1
    };

    const res = await listUsers(
      {
        search: "kamal+test",
        role: USER_ROLES.CUSTOMER,
        status: USER_STATUSES.ACTIVE,
        page: 1,
        limit: 10
      },
      { User: mockUserModel }
    );

    assert.equal(res.users.length, 1);
    assert.equal(res.pagination.total, 1);
    assert.equal(res.pagination.totalPages, 1);
    assert.equal(capturedFilter.user_role, USER_ROLES.CUSTOMER);
    assert.equal(capturedFilter.account_status, USER_STATUSES.ACTIVE);
    assert.equal(Array.isArray(capturedFilter.$or), true);
  });

  it("throws 404 when getting details for a missing user", async () => {
    const mockUserModel = {
      findById: () => ({
        select: async () => null
      })
    };

    await assert.rejects(
      () => getUserDetails("65f1a2b3c4d5e6f7a8b9c0d1", { User: mockUserModel }),
      (err) => err.statusCode === 404
    );
  });

  it("prevents an admin from suspending their own account", async () => {
    const req = { user: { id: "65f1a2b3c4d5e6f7a8b9c0d1", user_role: USER_ROLES.ADMIN } };
    await assert.rejects(
      () =>
        updateUserStatus({
          userId: "65f1a2b3c4d5e6f7a8b9c0d1",
          status: USER_STATUSES.SUSPENDED,
          reason: "Testing self suspension",
          req
        }),
      (err) => err.statusCode === 400
    );
  });

  it("updates user status, syncs Customer status, and records AuditLog", async () => {
    let saved = false;
    let syncedCustomerUpdate = null;
    let auditParams = null;

    const fakeUser = {
      _id: "user-123",
      user_role: USER_ROLES.CUSTOMER,
      account_status: USER_STATUSES.ACTIVE,
      save: async () => {
        saved = true;
      }
    };

    const deps = {
      User: {
        findById: () => ({
          select: async () => fakeUser
        })
      },
      Customer: {
        findOneAndUpdate: async (query, update) => {
          syncedCustomerUpdate = { query, update };
        }
      },
      Provider: {},
      auditLogger: async (params) => {
        auditParams = params;
      }
    };

    const updated = await updateUserStatus(
      {
        userId: "user-123",
        status: USER_STATUSES.SUSPENDED,
        reason: "Repeated no-shows",
        req: { user: { id: "admin-1", user_role: USER_ROLES.ADMIN } }
      },
      deps
    );

    assert.equal(saved, true);
    assert.equal(updated.account_status, USER_STATUSES.SUSPENDED);
    assert.deepEqual(syncedCustomerUpdate, {
      query: { user_id: "user-123" },
      update: { account_status: USER_STATUSES.SUSPENDED }
    });
    assert.equal(auditParams.action, "UPDATE_USER_STATUS");
    assert.deepEqual(auditParams.previousState, { account_status: USER_STATUSES.ACTIVE });
    assert.deepEqual(auditParams.newState, {
      account_status: USER_STATUSES.SUSPENDED,
      reason: "Repeated no-shows"
    });
  });

  it("reviews provider verification, activates pending provider & user, and logs audit", async () => {
    let providerSaved = false;
    let userUpdateCall = null;
    let auditParams = null;

    const fakeProvider = {
      _id: "prov-1",
      user_id: "user-p1",
      verification_status: PROVIDER_VERIFICATION_STATUSES.PENDING,
      account_status: PROVIDER_ACCOUNT_STATUSES.PENDING,
      verification_documents: [{ document_type: "NIC", verified_at: null, verified_by: null }],
      save: async () => {
        providerSaved = true;
      }
    };

    const deps = {
      Provider: {
        findById: async () => fakeProvider
      },
      User: {
        findByIdAndUpdate: async (id, update) => {
          userUpdateCall = { id, update };
        }
      },
      auditLogger: async (params) => {
        auditParams = params;
      }
    };

    const result = await reviewProviderVerification(
      {
        providerId: "prov-1",
        verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
        reason: "All documents verified",
        req: { user: { id: "admin-1", user_role: USER_ROLES.ADMIN } }
      },
      deps
    );

    assert.equal(providerSaved, true);
    assert.equal(result.verification_status, PROVIDER_VERIFICATION_STATUSES.VERIFIED);
    assert.equal(result.account_status, PROVIDER_ACCOUNT_STATUSES.ACTIVE);
    assert.ok(result.verification_documents[0].verified_at instanceof Date);
    assert.equal(result.verification_documents[0].verified_by, "admin-1");
    assert.deepEqual(userUpdateCall, {
      id: "user-p1",
      update: { account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE }
    });
    assert.equal(auditParams.action, "REVIEW_PROVIDER_VERIFICATION");
  });
});
