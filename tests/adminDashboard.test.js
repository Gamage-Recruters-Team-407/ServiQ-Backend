const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  getDashboardSummary,
  deduplicateRecentAdminLogs,
  formatAuditDescription
} = require("../src/services/adminDashboard.service");

describe("Admin Dashboard Summary Service", () => {
  it("aggregates users, services, bookings, actionRequired queues, and formats recentAuditLogs", async () => {
    const fakeLogs = [
      {
        _id: "log-1",
        action: "UPDATE_USER_STATUS",
        resource_type: "User",
        outcome: "SUCCESS",
        logged_at: "2026-11-04T05:58:05.241Z"
      }
    ];

    const deps = {
      User: {
        countDocuments: async (filter) => {
          if (filter.user_role === "Customer") return 120;
          if (filter.user_role === "Service Provider") return 35;
          if (filter.account_status === "Suspended") return 4;
          return 0;
        }
      },
      Provider: {
        countDocuments: async (filter) => {
          if (filter.account_status) {
            assert.deepEqual(filter, { account_status: "Active" });
            return 21;
          }
          if (filter["verification_documents.0"].$exists === false) {
            assert.ok(["Pending", "Under Review"].includes(filter.verification_status));
            return filter.verification_status === "Pending" ? 7 : 1;
          }
          assert.deepEqual(filter, {
            "verification_documents.0": { $exists: true },
            verification_status: { $in: ["Pending", "Under Review"] }
          });
          return 6;
        }
      },
      Service: {
        countDocuments: async (filter) => (filter.status === "Active" ? 80 : 12)
      },
      ServiceCategory: {
        countDocuments: async () => 10
      },
      listBookings: async (_actor, { page, limit }) => {
        const items = Array.from({ length: limit }, (_, index) => {
          const position = (page - 1) * limit + index;
          return {
            id: String(position),
            requested_at: "2026-11-04T05:58:05.241Z",
            booking_status: position < 200 ? "Completed" : position < 225 ? "Requested" : "Cancelled"
          };
        });
        return { items, pagination: { total_pages: 5 } };
      },
      countPaymentAttention: async () => 5,
      Payout: {
        countDocuments: async () => 3
      },
      Dispute: {
        countDocuments: async () => 2
      },
      AuditLog: {
        find: () => ({
          select: () => ({
            sort: () => ({
              limit: async () => fakeLogs
            })
          })
        })
      }
    };

    const summary = await getDashboardSummary(deps);

    assert.deepEqual(summary.users, {
      totalCustomers: 120,
      totalProviders: 35,
      activeProviders: 21,
      suspendedUsers: 4,
      pendingProviderVerifications: 6
    });
    assert.deepEqual(summary.services, {
      activeServices: 80,
      inactiveServices: 12,
      activeCategories: 10
    });
    assert.deepEqual(summary.bookings, {
      totalBookings: 250,
      activeBookings: 25,
      completedBookings: 200
    });
    assert.deepEqual(summary.actionRequired, {
      pendingProviderVerifications: 6,
      failedOrPendingPayments: 5,
      pendingPayouts: 3,
      openDisputes: 2
    });
    assert.deepEqual(summary.providerVerification, { notSubmitted: 7, underReviewWithoutDocuments: 1 });
    assert.equal(summary.recentAuditLogs.length, 1);
    assert.equal(summary.recentAuditLogs[0].description, "Updated user account status");
  });

  it("filters booking requests and audit events by the selected Colombo calendar period", async () => {
    const now = new Date("2026-12-08T06:00:00.000Z");
    const records = [
      {
        id: "today", requested_at: "2026-12-08T02:00:00.000Z", booking_status: "Requested",
        customer: { name: "Sample Customer", email: "private@example.test" },
        service: { name: "Plumbing" }, provider: { name: "Sample Provider" }
      },
      { id: "first-day", requested_at: "2026-12-01T18:30:00.000Z", booking_status: "Completed" },
      { id: "previous-day", requested_at: "2026-12-01T18:29:59.999Z", booking_status: "Cancelled" },
      { id: "older", requested_at: "2026-10-01T00:00:00.000Z", booking_status: "Completed" }
    ];
    const model = { countDocuments: async () => 1 };
    const auditFilters = [];
    const deps = {
      User: model, Provider: model, Service: model, ServiceCategory: model,
      countPaymentAttention: async () => 1, Payout: model, Dispute: model,
      listBookings: async (_actor, { from, to }) => ({
        items: records.filter(({ requested_at }) => {
          const date = new Date(requested_at);
          return (!from || date >= from) && date <= to;
        }),
        pagination: { total_pages: 1 }
      }),
      AuditLog: { find: (filter) => {
        auditFilters.push(filter);
        return { select: () => ({ sort: () => ({ limit: async () => [] }) }) };
      } }
    };

    const lastWeek = await getDashboardSummary(deps, { period: "7d", now });
    const lastMonth = await getDashboardSummary(deps, { period: "30d", now });
    const all = await getDashboardSummary(deps, { period: "all", now });
    assert.deepEqual([lastWeek.bookings.totalBookings, lastMonth.bookings.totalBookings, all.bookings.totalBookings], [2, 3, 4]);
    assert.equal(lastWeek.period.from.toISOString(), "2026-12-01T18:30:00.000Z");
    assert.equal(lastMonth.period.from.toISOString(), "2026-11-08T18:30:00.000Z");
    assert.equal(lastWeek.bookingTrend.length, 7);
    assert.equal(lastMonth.bookingTrend.length, 30);
    assert.deepEqual(lastWeek.bookingTrend[0], { date: "2026-12-02", count: 1 });
    assert.deepEqual(all.bookingTrend, [{ date: "2026-10", count: 1 }, { date: "2026-12", count: 3 }]);
    assert.deepEqual(lastWeek.recentBookings.map(({ id }) => id), ["today", "first-day"]);
    assert.equal(lastWeek.recentBookings[0].customer_name, "Sample Customer");
    assert.equal(lastWeek.recentBookings[0].service_name, "Plumbing");
    assert.equal(lastWeek.recentBookings[0].provider_name, "Sample Provider");
    assert.equal(lastWeek.recentBookings[0].requested_at, records[0].requested_at);
    assert.equal(lastWeek.recentBookings[0].customer, undefined);
    assert.equal(lastWeek.recentBookings[1].customer_name, null);
    assert.deepEqual(lastWeek.bookingStatusBreakdown.find(({ status }) => status === "Completed"), { status: "Completed", count: 1 });
    assert.deepEqual(auditFilters[0].logged_at, { $gte: lastWeek.period.from, $lte: now });
    assert.equal(auditFilters[2].logged_at, undefined);
    assert.deepEqual(lastWeek.actionRequired, lastMonth.actionRequired);
  });

  it("deduplicates paired HTTP logs while preserving multiple distinct operations in the same minute and HTTP-only admin actions", () => {
    const rawLogs = [
      {
        _id: "http-3",
        action: "PATCH /api/admin/settings",
        actor_id: "admin-1",
        correlation_reference: "corr-3",
        logged_at: "2026-11-04T05:58:05.359Z"
      },
      {
        _id: "sem-3",
        action: "UPDATE_PLATFORM_SETTINGS",
        actor_id: "admin-1",
        correlation_reference: null,
        logged_at: "2026-11-04T05:58:05.241Z"
      },
      {
        _id: "http-2",
        action: "PATCH /api/admin/settings",
        actor_id: "admin-1",
        correlation_reference: "corr-2",
        logged_at: "2026-11-04T05:57:53.519Z"
      },
      {
        _id: "sem-2",
        action: "UPDATE_PLATFORM_SETTINGS",
        actor_id: "admin-1",
        correlation_reference: null,
        logged_at: "2026-11-04T05:57:53.437Z"
      },
      {
        _id: "http-only-1",
        action: "PATCH /api/admin/providers/:id/verification",
        actor_id: "admin-1",
        correlation_reference: "corr-ver",
        logged_at: "2026-11-03T12:35:25.426Z"
      }
    ];

    const result = deduplicateRecentAdminLogs(rawLogs, 10);
    assert.equal(result.length, 3);
    assert.equal(result[0]._id, "sem-3");
    assert.equal(result[0].description, "Updated platform settings");
    assert.equal(result[1]._id, "sem-2");
    assert.equal(result[2]._id, "http-only-1");
    assert.equal(result[2].description, "Updated provider verification");
  });

  it("deduplicates by correlation_reference when both semantic and HTTP logs share it", () => {
    const rawLogs = [
      {
        _id: "http-1",
        action: "PATCH /api/admin/users/:id/status",
        actor_id: "admin-1",
        correlation_reference: "req-abc",
        logged_at: "2026-11-30T10:00:00.000Z"
      },
      {
        _id: "sem-1",
        action: "UPDATE_USER_STATUS",
        actor_id: "admin-1",
        correlation_reference: "req-abc",
        logged_at: "2026-11-30T10:00:00.050Z"
      }
    ];

    const result = deduplicateRecentAdminLogs(rawLogs, 10);
    assert.equal(result.length, 1);
    assert.equal(result[0]._id, "sem-1");
  });

  it("formats technical action names into readable descriptions", () => {
    assert.equal(
      formatAuditDescription({ action: "UPDATE_PLATFORM_SETTINGS" }),
      "Updated platform settings"
    );
    assert.equal(
      formatAuditDescription({ action: "PATCH /api/admin/providers/:id/status" }),
      "Updated provider account status"
    );
  });
});
