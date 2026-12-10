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
        countDocuments: async () => 6
      },
      Service: {
        countDocuments: async (filter) => (filter.status === "Active" ? 80 : 12)
      },
      ServiceCategory: {
        countDocuments: async () => 10
      },
      Booking: {
        countDocuments: async (filter) => {
          if (!filter || Object.keys(filter).length === 0) return 250;
          if (filter.booking_status === "Completed") return 200;
          return 25;
        }
      },
      Payment: {
        countDocuments: async () => 5
      },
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
    assert.equal(summary.recentAuditLogs.length, 1);
    assert.equal(summary.recentAuditLogs[0].description, "Updated user account status");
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
