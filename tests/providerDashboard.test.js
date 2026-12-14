const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  getProviderDashboardSummary,
  verificationLabel,
  normalizePeriod
} = require("../src/services/providerDashboard.service");

function createQueryChain(result) {
  return {
    select: () => ({
      populate: () => ({
        populate: () => ({
          sort: () => ({
            limit: () => ({
              lean: async () => result
            })
          })
        }),
        sort: () => ({
          limit: () => ({
            lean: async () => result
          })
        })
      }),
      lean: async () => result
    }),
    lean: async () => result
  };
}

function createMockDeps(overrides = {}) {
  const providerDoc = {
    _id: "prov-1",
    user_id: "user-1",
    provider_type: "Business",
    business_information: { business_name: "Colombo Fixers" },
    coverage_area: { cities: ["Colombo"] },
    profile_completed: true,
    account_status: "Active",
    verification_status: "Verified",
    verification_documents: [{ document_type: "NIC", document_url: "/uploads/nic.pdf" }],
    rating_average: 4.8,
    rating_count: 10
  };

  return {
    User: {
      findById: () =>
        createQueryChain({
          _id: "user-1",
          first_name: "Nimal",
          last_name: "Perera",
          profile_image: "/uploads/providers/nimal.jpg",
          account_status: "Active"
        })
    },
    Provider: {
      findOne: () =>
        createQueryChain("provider" in overrides ? overrides.provider : providerDoc)
    },
    Service: {
      countDocuments: async (query) => (query.status ? 4 : 5)
    },
    Booking: {
      aggregate: async (pipeline) => {
        if (pipeline.some((s) => s.$group && s.$group._id && s.$group._id.month)) {
          return [{ _id: { year: 2026, month: 12, day: 10 }, count: 3 }];
        }
        return [
          { _id: "Requested", count: 2 },
          { _id: "Confirmed", count: 3 },
          { _id: "Completed", count: 5 }
        ];
      },
      find: () =>
        createQueryChain([
          {
            _id: "bkg-101",
            booking_reference: "BKG-20261210-AA11BB",
            booking_status: "Confirmed",
            service_location: { city: "Colombo" },
            total_amount: 7500,
            currency: "LKR",
            service_id: { name: "Pipe Repair" },
            customer_id: { profile_details: { first_name: "Kamal", last_name: "Silva" } },
            created_at: new Date("2026-12-10T09:00:00Z")
          }
        ])
    },
    Schedule: {
      find: () =>
        createQueryChain([
          {
            booking_id: "bkg-101",
            scheduled_start: new Date("2026-12-12T04:30:00Z")
          }
        ])
    },
    Earnings: {
      aggregate: async () => [
        { _id: "Available", count: 3, amount: 45000 },
        { _id: "Pending", count: 1, amount: 8000 },
        { _id: "Paid Out", count: 4, amount: 60000 }
      ]
    },
    Payout: {
      aggregate: async () => [
        { _id: "Pending", count: 1, amount: 15000 },
        { _id: "Successful", count: 2, amount: 60000 }
      ]
    },
    Review: {
      aggregate: async () => [{ _id: null, totalReviews: 12, averageRating: 4.92 }],
      find: () =>
        createQueryChain([
          {
            _id: "rev-1",
            rating_value: 5,
            review_text: "Very punctual and clean work.",
            service_id: { name: "Pipe Repair" },
            submitted_at: new Date("2026-12-09T12:00:00Z")
          }
        ])
    },
    Dispute: {
      aggregate: async () => [{ total: 1 }]
    }
  };
}

describe("Provider Dashboard Service (SRS §12, §21)", () => {
  it("computes KPIs, financial totals, trend, recent bookings with schedule, and disputes", async () => {
    const res = await getProviderDashboardSummary("user-1", { period: "30d" }, createMockDeps());

    assert.equal(res.period, "30d");
    assert.equal(res.profile.displayName, "Colombo Fixers");
    assert.equal(res.profile.verificationStatus, "Verified");
    assert.equal(res.kpis.totalBookings, 10);
    assert.equal(res.kpis.pendingRequests, 2);
    assert.equal(res.kpis.activeJobs, 3);
    assert.equal(res.kpis.completedJobs, 5);
    assert.equal(res.kpis.completionRate, 50);
    assert.equal(res.kpis.activeServices, 4);
    assert.equal(res.kpis.totalServices, 5);
    assert.equal(res.kpis.availableEarnings, 45000);
    assert.equal(res.kpis.pendingEarnings, 8000);
    assert.equal(res.kpis.paidOutEarnings, 60000);
    assert.equal(res.kpis.totalEarnings, 113000);
    assert.equal(res.kpis.pendingPayoutsCount, 1);
    assert.equal(res.kpis.pendingPayoutsAmount, 15000);
    assert.equal(res.kpis.completedPayoutsAmount, 60000);
    assert.equal(res.kpis.averageRating, 4.92);
    assert.equal(res.kpis.totalReviews, 12);
    assert.equal(res.kpis.openDisputes, 1);
    assert.equal(res.bookingTrend[0].label, "Dec 10");
    assert.equal(res.recentBookings[0].customer_name, "Kamal Silva");
    assert.ok(res.recentBookings[0].scheduled_start);
    assert.equal(res.recentReviews[0].service_name, "Pipe Repair");
  });

  it("derives 'Not Submitted' when verification is Pending with zero documents", () => {
    const label = verificationLabel({ verification_status: "Pending", verification_documents: [] });
    assert.equal(label, "Not Submitted");
  });

  it("returns safe zeroed dashboard defaults when provider record does not exist yet", async () => {
    const res = await getProviderDashboardSummary("user-1", { period: "7d" }, createMockDeps({ provider: null }));
    assert.equal(res.profile.providerId, null);
    assert.equal(res.profile.displayName, "Nimal Perera");
    assert.equal(res.profile.verificationStatus, "Not Submitted");
    assert.equal(res.kpis.totalBookings, 0);
    assert.equal(res.kpis.availableEarnings, 0);
    assert.deepEqual(res.recentBookings, []);
  });

  it("defaults unsupported periods to 30d", () => {
    assert.equal(normalizePeriod("invalid"), "30d");
    assert.equal(normalizePeriod("90d"), "90d");
  });
});
