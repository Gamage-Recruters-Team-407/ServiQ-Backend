const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  analyticsQuerySchema,
  analyticsExportSchema
} = require("../src/validators/analytics.validator");
const {
  getOverviewAnalytics,
  getBookingReports,
  getFinancialReports,
  getOperationalReports,
  exportAnalyticsCsv
} = require("../src/services/analytics.service");

function createMockDeps() {
  const sampleBookings = [
    {
      _id: "bkg-1",
      booking_reference: "BKG-20261207-AABBCC",
      booking_status: "Completed",
      service_location: { city: "Colombo" },
      created_at: new Date("2026-12-01T10:00:00Z")
    }
  ];

  const createQueryChain = (result) => ({
    select: () => ({
      populate: () => ({
        sort: () => ({
          skip: () => ({
            limit: () => ({
              lean: async () => result
            })
          }),
          limit: () => ({
            lean: async () => result
          })
        })
      }),
      sort: () => ({
        skip: () => ({
          limit: () => ({
            lean: async () => result
          })
        }),
        limit: () => ({
          lean: async () => result
        })
      }),
      lean: async () => result
    })
  });

  return {
    User: {
      countDocuments: async () => 120,
      aggregate: async () => [{ _id: "Active", count: 115 }, { _id: "Suspended", count: 5 }]
    },
    Provider: {
      countDocuments: async () => 35,
      aggregate: async () => [{ _id: "Verified", count: 30 }, { _id: "Pending", count: 5 }]
    },
    Service: {
      find: () => createQueryChain([])
    },
    Booking: {
      countDocuments: async () => 45,
      aggregate: async (pipeline) => {
        if (pipeline.some((stage) => stage.$group && stage.$group._id?.month)) {
          return [{ _id: { year: 2026, month: 12 }, count: 45 }];
        }
        return [{ _id: "Completed", count: 40 }, { _id: "Pending", count: 5 }];
      },
      find: () => createQueryChain(sampleBookings)
    },
    Payment: {
      aggregate: async () => [{ _id: "Successful", count: 40, total: 250000, totalAmount: 250000 }]
    },
    Commission: {
      aggregate: async () => [
        { _id: "Applied", count: 40, total: 25000, grossAmount: 250000, commissionAmount: 25000 }
      ]
    },
    Earnings: {
      aggregate: async () => [{ _id: "Available", count: 40, netAmount: 225000 }]
    },
    Payout: {
      aggregate: async () => [{ _id: "Successful", count: 20, totalAmount: 150000 }]
    },
    Review: {
      aggregate: async () => [{ _id: null, totalReviews: 30, averageRating: 4.75 }]
    },
    Dispute: {
      countDocuments: async () => 3,
      aggregate: async () => [{ _id: { status: "Open", category: "Service Quality" }, count: 3 }]
    }
  };
}

describe("Analytics Validator", () => {
  it("accepts valid query filters and defaults", () => {
    const parsed = analyticsQuerySchema.parse({ period: "30d" });
    assert.equal(parsed.period, "30d");
    assert.equal(parsed.page, 1);
    assert.equal(parsed.limit, 20);
  });

  it("rejects startDate after endDate", () => {
    const result = analyticsQuerySchema.safeParse({
      startDate: "2026-12-10",
      endDate: "2026-12-01"
    });
    assert.equal(result.success, false);
  });

  it("accepts valid export reportType", () => {
    const parsed = analyticsExportSchema.parse({ reportType: "financials" });
    assert.equal(parsed.reportType, "financials");
  });
});

describe("Analytics Service (Dev18)", () => {
  it("returns overview KPIs, monthly trend, and recent bookings", async () => {
    const result = await getOverviewAnalytics({ period: "30d" }, createMockDeps());
    assert.equal(result.kpis.totalUsers, 120);
    assert.equal(result.kpis.totalProviders, 35);
    assert.equal(result.kpis.totalBookings, 45);
    assert.equal(result.kpis.totalRevenue, 250000);
    assert.equal(result.kpis.totalCommission, 25000);
    assert.equal(result.kpis.openDisputes, 3);
    assert.equal(result.monthlyTrend.length, 1);
    assert.equal(result.recentBookings.length, 1);
  });

  it("returns booking reports with status breakdown and pagination", async () => {
    const result = await getBookingReports({ period: "30d", page: 1, limit: 20 }, createMockDeps());
    assert.ok(Array.isArray(result.statusBreakdown));
    assert.equal(result.bookings[0].booking_reference, "BKG-20261207-AABBCC");
    assert.equal(result.pagination.total, 45);
  });

  it("returns financial reports across payments, commissions, earnings, and payouts", async () => {
    const result = await getFinancialReports({ period: "30d" }, createMockDeps());
    assert.equal(result.payments[0].totalAmount, 250000);
    assert.equal(result.commissions[0].commissionAmount, 25000);
    assert.equal(result.earnings[0].netAmount, 225000);
    assert.equal(result.payouts[0].totalAmount, 150000);
  });

  it("returns operational reports for users, providers, reviews, and disputes", async () => {
    const result = await getOperationalReports({ period: "30d" }, createMockDeps());
    assert.equal(result.reviews.totalReviews, 30);
    assert.equal(result.reviews.averageRating, 4.75);
    assert.equal(result.disputes[0].count, 3);
  });

  it("exports CSV reports cleanly", async () => {
    const csv = await exportAnalyticsCsv("bookings", { period: "30d" }, createMockDeps());
    assert.ok(csv.includes("Booking Reference,City,Address,Amount (LKR),Status,Created At"));
    assert.ok(csv.includes("BKG-20261207-AABBCC,Colombo"));
  });
});
