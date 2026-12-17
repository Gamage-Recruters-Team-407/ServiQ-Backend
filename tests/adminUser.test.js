const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const express = require("express");

const {
  listUsers,
  getProviderBookingCounts,
  getProviderCategoryNames,
  getUserDetails,
  updateUserStatus,
  reviewProviderVerification
} = require("../src/services/adminUser.service");
const { recordAuditLog } = require("../src/utils/auditLogger");
const {
  objectIdSchema,
  listUsersQuerySchema,
  updateUserStatusSchema,
  reviewProviderVerificationSchema,
  validateRequest
} = require("../src/validators/admin.validator");
const {
  USER_ROLES,
  USER_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  NOTIFICATION_EVENT_TYPES,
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

  it("passes Zod-coerced pagination to the controller with the Express query getter", async () => {
    const app = express();
    app.get("/", validateRequest(listUsersQuerySchema, "query"), (req, res) => {
      res.json(req.validatedQuery);
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/?page=2&search=%20Alice%20`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        page: 2, limit: 20, search: "Alice", sortBy: "created_at", sortOrder: "desc"
      });
    } finally {
      server.close();
    }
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
  it("returns unique catalogue names for each provider and ignores missing references", async () => {
    const query = {
      select: () => query,
      populate: ({ path, select }) => {
        assert.equal(path, "service_category_ids");
        assert.equal(select, "name");
        return query;
      },
      lean: async () => [
        { _id: "provider-a", service_category_ids: [{ name: "Plumbing" }, null, { name: "Cleaning" }, { name: "Plumbing" }] },
        { _id: "provider-b", service_category_ids: [] }
      ]
    };

    const names = await getProviderCategoryNames({
      ProviderModel: {
        find: (filter) => {
          assert.deepEqual(filter, { "service_category_ids.0": { $exists: true } });
          return query;
        }
      }
    });

    assert.deepEqual(names, { "provider-a": ["Plumbing", "Cleaning"], "provider-b": [] });
  });

  it("counts bookings from every page of the booking service by provider ID", async () => {
    const actor = { type: "admin", userId: "admin-1" };
    const pages = [
      [{ provider_id: "provider-a" }, { provider_id: "provider-b" }],
      [{ provider_id: "provider-a" }, {}]
    ];
    const requestedPages = [];

    const counts = await getProviderBookingCounts(actor, {
      listBookings: async (requestedActor, { page, limit }) => {
        assert.equal(requestedActor, actor);
        assert.equal(limit, 50);
        requestedPages.push(page);
        return { items: pages[page - 1], pagination: { total_pages: pages.length } };
      }
    });

    assert.deepEqual(requestedPages, [1, 2]);
    assert.deepEqual(counts, { "provider-a": 2, "provider-b": 1 });
  });

  it("lists users with search filter and pagination", async () => {
    let capturedFilter = null;
    const users = ["u1", "u2", "u3"].map((_id) => ({ _id, toJSON: () => ({ _id, full_name: "Customer" }) }));
    const mockUserModel = {
      find: (filter) => {
        capturedFilter = filter;
        return {
          select: () => ({
            sort: () => ({
              skip: () => ({
                limit: async () => users
              })
            })
          })
        };
      },
      countDocuments: async () => users.length
    };

    const res = await listUsers(
      {
        search: "kamal+test",
        role: USER_ROLES.CUSTOMER,
        status: USER_STATUSES.ACTIVE,
        page: 1,
        limit: 10
      },
      {
        User: mockUserModel,
        Customer: {
          find: (filter) => {
            assert.deepEqual(filter, { user_id: { $in: ["u1", "u2", "u3"] } });
            return { select: () => ({ lean: async () => [
              { _id: "customer-1", user_id: "u1" }, { _id: "customer-2", user_id: "u2" }
            ] }) };
          }
        },
        Booking: {
          aggregate: async (pipeline) => {
            assert.deepEqual(pipeline, [
              { $match: { customer_id: { $in: ["customer-1", "customer-2"] } } },
              { $group: { _id: "$customer_id", count: { $sum: 1 } } }
            ]);
            return [{ _id: "customer-1", count: 2 }];
          }
        }
      }
    );

    assert.deepEqual(res.users.map((user) => user.bookings_count), [2, 0, null]);
    assert.equal(res.users[0].full_name, "Customer");
    assert.equal(res.pagination.total, 3);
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

  it("returns the selected customer's booking total across statuses, including zero", async () => {
    const user = { _id: "user-1", user_role: USER_ROLES.CUSTOMER };
    const loadDetails = (profile) => getUserDetails(user._id, {
      User: { findById: () => ({ select: async () => user }) },
      Customer: { findOne: async (query) => {
        assert.deepEqual(query, { user_id: user._id });
        return profile;
      } },
      Booking: {
        countDocuments: async (query) => {
          assert.deepEqual(query, { customer_id: profile?._id });
          return profile._id === "customer-1" ? 2 : 0;
        }
      }
    });

    assert.equal((await loadDetails({ _id: "customer-1" })).bookings_count, 2);
    assert.equal((await loadDetails({ _id: "customer-without-bookings" })).bookings_count, 0);
    assert.equal((await loadDetails(null)).bookings_count, null);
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

  it("rejects activation of an unverified provider before writing account changes", async () => {
    const user = {
      _id: "provider-user",
      user_role: USER_ROLES.PROVIDER,
      account_status: USER_STATUSES.SUSPENDED
    };

    await assert.rejects(
      () => updateUserStatus(
        { userId: user._id, status: USER_STATUSES.ACTIVE, reason: "Reactivate account" },
        {
          transaction: (operation) => operation({}),
          User: { findById: async () => user },
          Provider: { findOne: async () => ({ verification_status: PROVIDER_VERIFICATION_STATUSES.PENDING }) }
        }
      ),
      (error) => error.statusCode === 409
    );
    assert.equal(user.account_status, USER_STATUSES.SUSPENDED);
  });

  it("updates user status, syncs Customer status, and records AuditLog", async () => {
    const session = {};
    let saved = false;
    let syncedCustomerUpdate = null;
    let auditParams = null;
    const notifications = [];

    const fakeUser = {
      _id: "user-123",
      user_role: USER_ROLES.CUSTOMER,
      account_status: USER_STATUSES.ACTIVE,
      save: async (options) => {
        assert.equal(options.session, session);
        saved = true;
      }
    };

    const deps = {
      transaction: (operation) => operation(session),
      User: {
        findById: async (_id, _projection, options) => {
          assert.equal(options.session, session);
          return fakeUser;
        }
      },
      Customer: {
        findOneAndUpdate: async (query, update, options) => {
          assert.equal(options.session, session);
          syncedCustomerUpdate = { query, update };
        }
      },
      Provider: {},
      auditLogger: async (params) => {
        auditParams = params;
      },
      notificationService: { notify: async (payload) => notifications.push(payload) }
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
      query: { user_id: "user-123", account_status: { $ne: USER_STATUSES.SUSPENDED } },
      update: { account_status: USER_STATUSES.SUSPENDED }
    });
    assert.equal(auditParams.session, session);
    assert.equal(auditParams.action, "UPDATE_USER_STATUS");
    assert.deepEqual(auditParams.previousState, { account_status: USER_STATUSES.ACTIVE });
    assert.deepEqual(auditParams.newState, {
      account_status: USER_STATUSES.SUSPENDED,
      reason: "Repeated no-shows"
    });
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].recipientId, fakeUser._id);
    assert.equal(notifications[0].eventType, NOTIFICATION_EVENT_TYPES.OTHER);
    assert.equal(notifications[0].relatedRecordId, fakeUser._id);
  });

  it("does not commit either status when the audit write fails", async () => {
    const committed = { user: "Active", profile: "Active" };
    const pending = { ...committed };
    const session = {};
    const user = {
      _id: "customer-1", user_role: USER_ROLES.CUSTOMER, account_status: "Active",
      async save(options) {
        assert.equal(options.session, session);
        pending.user = this.account_status;
      }
    };

    await assert.rejects(() => updateUserStatus(
      { userId: user._id, status: "Suspended", reason: "Policy violation" },
      {
        transaction: async (operation) => {
          const result = await operation(session);
          Object.assign(committed, pending);
          return result;
        },
        User: { findById: async () => user },
        Customer: { findOneAndUpdate: async (_filter, update, options) => {
          assert.equal(options.session, session);
          pending.profile = update.account_status;
          return { account_status: "Active" };
        } },
        auditLogger: async ({ session: auditSession }) => {
          assert.equal(auditSession, session);
          assert.deepEqual(pending, { user: "Suspended", profile: "Suspended" });
          throw new Error("Audit write failed");
        }
      }
    ), /Audit write failed/);
    assert.deepEqual(committed, { user: "Active", profile: "Active" });
  });

  it("reviews provider verification, activates pending provider & user, and logs audit", async () => {
    let providerSaved = false;
    let userUpdateCall = null;
    let auditParams = null;
    const notifications = [];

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
      },
      notificationService: { notify: async (payload) => notifications.push(payload) }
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
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].recipientId, fakeProvider.user_id);
    assert.equal(notifications[0].eventType, NOTIFICATION_EVENT_TYPES.OTHER);
    assert.equal(notifications[0].relatedRecordId, fakeProvider._id);
  });
});
