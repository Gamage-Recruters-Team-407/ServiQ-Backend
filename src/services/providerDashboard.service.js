
const {
  User,
  Provider,
  Service,
  Booking,
  Schedule,
  Earnings,
  Payout,
  Review,
  Dispute
} = require("../models");

const {
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  SERVICE_STATUSES,
  BOOKING_STATUSES,
  EARNINGS_STATUSES,
  PAYOUT_STATUSES,
  REVIEW_STATUSES,
  REVIEW_MODERATION_STATUSES,
  DISPUTE_STATUSES
} = require("../constants/enums");

const defaultModels = {
  User,
  Provider,
  Service,
  Booking,
  Schedule,
  Earnings,
  Payout,
  Review,
  Dispute
};

const VALID_PERIODS = new Set([
  "7d",
  "30d",
  "90d",
  "1y"
]);

const DAYS_MAP = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "1y": 365
};

const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr",
  "May", "Jun", "Jul", "Aug",
  "Sep", "Oct", "Nov", "Dec"
];

const TIMEZONE = "Asia/Colombo";

const CACHE_TTL_MS = 15_000;
const CACHE_MAX_ENTRIES = 100;

const dashboardCache = new Map();
const inflightRequests = new Map();

// ========================================
// HELPER FUNCTIONS
// ========================================

function normalizePeriod(period) {
  return VALID_PERIODS.has(period)
    ? period
    : "30d";
}

function verificationLabel(provider) {
  if (!provider) return "Not Submitted";

  const noDocs =
    !(provider.verification_documents || []).length;

  return provider.verification_status ===
    PROVIDER_VERIFICATION_STATUSES.PENDING &&
    noDocs
    ? "Not Submitted"
    : provider.verification_status ||
        PROVIDER_VERIFICATION_STATUSES.PENDING;
}

function resolveDisplayName(provider, user) {
  if (
    provider?.provider_type === PROVIDER_TYPES.BUSINESS &&
    provider?.business_information?.business_name
  ) {
    return provider.business_information.business_name;
  }

  const fullName =
    `${user?.first_name || ""} ${user?.last_name || ""}`.trim();

  return fullName || "Service Provider";
}

function buildCacheKey(userId, period) {
  return `${String(userId)}:${period}`;
}

// ========================================
// DASHBOARD CACHE
// ========================================

async function withCache(
  userId,
  period,
  filters,
  deps,
  loader
) {
  if (deps !== defaultModels) {
    return loader();
  }

  const key = buildCacheKey(userId, period);

  const forceRefresh =
    filters?.refresh === "true";

  if (!forceRefresh) {
    const cached = dashboardCache.get(key);

    if (
      cached &&
      cached.expiresAt > Date.now()
    ) {
      return cached.value;
    }

    if (inflightRequests.has(key)) {
      return inflightRequests.get(key);
    }
  }

  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      if (
        dashboardCache.size >= CACHE_MAX_ENTRIES
      ) {
        const oldestKey =
          dashboardCache.keys().next().value;

        dashboardCache.delete(oldestKey);
      }

      dashboardCache.set(key, {
        value,
        expiresAt: Date.now() + CACHE_TTL_MS
      });

      return value;
    })
    .finally(() => {
      if (
        inflightRequests.get(key) === promise
      ) {
        inflightRequests.delete(key);
      }
    });

  inflightRequests.set(key, promise);

  return promise;
}

// ========================================
// EMPTY DASHBOARD RESPONSE
// ========================================

function buildEmptyDashboard(period, user) {
  return {
    period,

    profile: {
      providerId: null,

      displayName: resolveDisplayName(
        null,
        user
      ),

      providerType: PROVIDER_TYPES.INDIVIDUAL,

      profileImage:
        user?.profile_image || null,

      city: null,

      profileCompleted: false,

      accountStatus:
        user?.account_status ||
        PROVIDER_ACCOUNT_STATUSES.PENDING,

      verificationStatus: "Not Submitted",

      verificationRejectionReason: null
    },

    kpis: {
      totalBookings: 0,
      pendingRequests: 0,
      activeJobs: 0,
      completedJobs: 0,
      cancelledOrRejected: 0,
      completionRate: 0,
      totalServices: 0,
      activeServices: 0,
      totalEarnings: 0,
      availableEarnings: 0,
      pendingEarnings: 0,
      paidOutEarnings: 0,
      pendingPayoutsCount: 0,
      pendingPayoutsAmount: 0,
      completedPayoutsAmount: 0,
      averageRating: 0,
      totalReviews: 0,
      openDisputes: 0
    },

    bookingStatusBreakdown: [],
    bookingTrend: [],
    recentBookings: [],
    recentReviews: [],

    generatedAt: new Date().toISOString()
  };
}

// ========================================
// GET PROVIDER DASHBOARD SUMMARY
// ========================================

async function getProviderDashboardSummary(
  userId,
  filters = {},
  deps = defaultModels
) {
  const models = {
    ...defaultModels,
    ...deps
  };

  const period = normalizePeriod(
    filters?.period
  );

  return withCache(
    userId,
    period,
    filters,
    deps,

    async () => {
      // ========================================
      // LOAD USER AND PROVIDER
      // ========================================

      const [user, provider] =
        await Promise.all([
          models.User.findById(userId)
            .select(
              "first_name last_name email profile_image account_status"
            )
            .lean(),

          models.Provider.findOne({
            user_id: userId
          })
            .select(
              "provider_type business_information.business_name coverage_area.cities profile_completed account_status verification_status verification_rejection_reason verification_documents._id rating_average rating_count"
            )
            .lean()
        ]);

      if (!provider) {
        return buildEmptyDashboard(
          period,
          user
        );
      }

      const providerId = provider._id;

      const now = new Date();

      const days = DAYS_MAP[period] || 30;

      const periodStart = new Date(
        now.getTime() -
          days * 24 * 60 * 60 * 1000
      );

      const groupByDay =
        period === "7d" ||
        period === "30d";

      // ========================================
      // BOOKING TREND GROUPING
      // ========================================

      const trendGroupId = groupByDay
        ? {
            year: {
              $year: {
                date: "$created_at",
                timezone: TIMEZONE
              }
            },

            month: {
              $month: {
                date: "$created_at",
                timezone: TIMEZONE
              }
            },

            day: {
              $dayOfMonth: {
                date: "$created_at",
                timezone: TIMEZONE
              }
            }
          }
        : {
            year: {
              $year: {
                date: "$created_at",
                timezone: TIMEZONE
              }
            },

            month: {
              $month: {
                date: "$created_at",
                timezone: TIMEZONE
              }
            }
          };

      const trendSort = groupByDay
        ? {
            "_id.year": 1,
            "_id.month": 1,
            "_id.day": 1
          }
        : {
            "_id.year": 1,
            "_id.month": 1
          };

      const openDisputeStatuses = [
        DISPUTE_STATUSES.SUBMITTED,
        DISPUTE_STATUSES.UNDER_REVIEW,
        DISPUTE_STATUSES.IN_INVESTIGATION,
        DISPUTE_STATUSES.ESCALATED
      ].filter(Boolean);

      // ========================================
      // FETCH DASHBOARD DATA
      // ========================================

      const [
        bookingStatusAgg,
        bookingTrendAgg,
        recentBookingsRaw,
        totalServices,
        activeServices,
        earningsAgg,
        payoutAgg,
        reviewAgg,
        recentReviewsRaw,
        openDisputesAgg
      ] = await Promise.all([

        // BOOKING STATUS COUNTS

        models.Booking.aggregate([
          {
            $match: {
              provider_id: providerId
            }
          },

          {
            $group: {
              _id: "$booking_status",
              count: { $sum: 1 }
            }
          },

          {
            $sort: {
              count: -1,
              _id: 1
            }
          }
        ]),

        // BOOKING TRENDS

        models.Booking.aggregate([
          {
            $match: {
              provider_id: providerId,

              created_at: {
                $gte: periodStart,
                $lte: now
              }
            }
          },

          {
            $group: {
              _id: trendGroupId,
              count: { $sum: 1 }
            }
          },

          {
            $sort: trendSort
          }
        ]),

        // RECENT BOOKINGS

        models.Booking.find({
          provider_id: providerId
        })
          .select(
            "booking_reference booking_status service_location total_amount currency requested_at created_at service_id customer_id"
          )
          .populate(
            "service_id",
            "name"
          )
          .populate({
            path: "customer_id",

            select:
              "profile_details.first_name profile_details.last_name user_id",

            populate: {
              path: "user_id",

              select:
                "first_name last_name"
            }
          })
          .sort({
            created_at: -1,
            _id: -1
          })
          .limit(20)
          .lean(),

        // TOTAL SERVICES

        models.Service.countDocuments({
          provider_id: providerId
        }),

        // ACTIVE SERVICES

        models.Service.countDocuments({
          provider_id: providerId,
          status: SERVICE_STATUSES.ACTIVE
        }),

        // EARNINGS SUMMARY

        models.Earnings.aggregate([
          {
            $match: {
              provider_id: providerId
            }
          },

          {
            $group: {
              _id: "$earnings_status",

              count: {
                $sum: 1
              },

              amount: {
                $sum: "$earnings_amount"
              }
            }
          }
        ]),

        // PAYOUT SUMMARY

        models.Payout.aggregate([
          {
            $match: {
              provider_id: providerId
            }
          },

          {
            $group: {
              _id: "$payout_status",

              count: {
                $sum: 1
              },

              amount: {
                $sum: "$payout_amount"
              }
            }
          }
        ]),

        // ========================================
        // REVIEW RATING AGGREGATION - DEV 13
        // Only published and approved reviews
        // contribute to provider ratings.
        // ========================================

        models.Review.aggregate([
          {
            $match: {
              provider_id: providerId,

              review_status:
                REVIEW_STATUSES.PUBLISHED,

              moderation_status:
                REVIEW_MODERATION_STATUSES.APPROVED
            }
          },

          {
            $group: {
              _id: null,

              totalReviews: {
                $sum: 1
              },

              averageRating: {
                $avg: "$rating_value"
              }
            }
          }
        ]),

        // ========================================
        // RECENT REVIEWS - DEV 13
        // Only published and approved reviews
        // are visible on the dashboard.
        // ========================================

        models.Review.find({
          provider_id: providerId,

          review_status:
            REVIEW_STATUSES.PUBLISHED,

          moderation_status:
            REVIEW_MODERATION_STATUSES.APPROVED
        })
          .select(
            "rating_value review_text submitted_at created_at service_id"
          )
          .populate(
            "service_id",
            "name"
          )
          .sort({
            submitted_at: -1,
            created_at: -1
          })
          .limit(3)
          .lean(),

        // OPEN DISPUTES

        models.Dispute.aggregate([
          {
            $match:
              openDisputeStatuses.length
                ? {
                    dispute_status: {
                      $in: openDisputeStatuses
                    }
                  }
                : {}
          },

          {
            $lookup: {
              from: "bookings",

              let: {
                bid: "$booking_id"
              },

              pipeline: [
                {
                  $match: {
                    $expr: {
                      $eq: [
                        "$_id",
                        "$$bid"
                      ]
                    },

                    provider_id: providerId
                  }
                },

                {
                  $project: {
                    _id: 1
                  }
                }
              ],

              as: "booking"
            }
          },

          {
            $match: {
              "booking.0": {
                $exists: true
              }
            }
          },

          {
            $count: "total"
          }
        ])
      ]);

      // ========================================
      // BOOKING PRIORITY
      // ========================================

      const bookingPriority = (status) => {
        if (
          status === BOOKING_STATUSES.IN_PROGRESS
        ) return 0;

        if (
          status === BOOKING_STATUSES.CONFIRMED
        ) return 1;

        if (
          status === BOOKING_STATUSES.ACCEPTED
        ) return 2;

        if (
          status === BOOKING_STATUSES.REQUESTED
        ) return 3;

        if (
          status === BOOKING_STATUSES.COMPLETED
        ) return 4;

        return 5;
      };

      const prioritizedBookingsRaw = [
        ...(recentBookingsRaw || [])
      ]
        .sort((a, b) => {
          const diff =
            bookingPriority(a.booking_status) -
            bookingPriority(b.booking_status);

          if (diff !== 0) {
            return diff;
          }

          return (
            new Date(
              b.created_at || 0
            ).getTime() -

            new Date(
              a.created_at || 0
            ).getTime()
          );
        })
        .slice(0, 7);

      // ========================================
      // BOOKING SCHEDULES
      // ========================================

      const bookingIds = prioritizedBookingsRaw
        .map((booking) => booking._id)
        .filter(Boolean);

      const schedules =
        bookingIds.length && models.Schedule
          ? await models.Schedule.find({
              booking_id: {
                $in: bookingIds
              }
            })
              .select(
                "booking_id scheduled_start scheduled_end schedule_status"
              )
              .lean()
          : [];

      const scheduleByBookingId = new Map(
        (schedules || []).map((schedule) => [
          String(schedule.booking_id),
          schedule
        ])
      );

      // ========================================
      // BOOKING STATISTICS
      // ========================================

      const statusCountMap = new Map();

      for (
        const item of bookingStatusAgg || []
      ) {
        statusCountMap.set(
          item._id || "Unknown",
          Number(item.count || 0)
        );
      }

      const totalBookings = Array.from(
        statusCountMap.values()
      ).reduce(
        (sum, number) => sum + number,
        0
      );

      const pendingRequests =
        statusCountMap.get(
          BOOKING_STATUSES.REQUESTED
        ) || 0;

      const activeJobs =
        (
          statusCountMap.get(
            BOOKING_STATUSES.ACCEPTED
          ) || 0
        ) +
        (
          statusCountMap.get(
            BOOKING_STATUSES.CONFIRMED
          ) || 0
        ) +
        (
          statusCountMap.get(
            BOOKING_STATUSES.IN_PROGRESS
          ) || 0
        );

      const completedJobs =
        statusCountMap.get(
          BOOKING_STATUSES.COMPLETED
        ) || 0;

      const cancelledOrRejected =
        (
          statusCountMap.get(
            BOOKING_STATUSES.CANCELLED
          ) || 0
        ) +
        (
          statusCountMap.get(
            BOOKING_STATUSES.REJECTED
          ) || 0
        );

      const completionRate =
        totalBookings > 0
          ? Number(
              (
                (completedJobs / totalBookings) *
                100
              ).toFixed(1)
            )
          : 0;

      // ========================================
      // EARNINGS STATISTICS
      // ========================================

      let totalEarnings = 0;
      let availableEarnings = 0;
      let pendingEarnings = 0;
      let paidOutEarnings = 0;

      for (const row of earningsAgg || []) {
        const amount = Number(
          row.amount || 0
        );

        const status = row._id;

        if (
          status !== EARNINGS_STATUSES.REVERSED
        ) {
          totalEarnings += amount;
        }

        if (
          status === EARNINGS_STATUSES.AVAILABLE ||
          status === EARNINGS_STATUSES.CONFIRMED ||
          status === EARNINGS_STATUSES.PARTIALLY_ADJUSTED ||
          status === EARNINGS_STATUSES.ADJUSTED
        ) {
          availableEarnings += amount;

        } else if (
          status === EARNINGS_STATUSES.PENDING ||
          status === EARNINGS_STATUSES.CALCULATED ||
          status === EARNINGS_STATUSES.ON_HOLD
        ) {
          pendingEarnings += amount;

        } else if (
          status === EARNINGS_STATUSES.PAID_OUT
        ) {
          paidOutEarnings += amount;
        }
      }

      // ========================================
      // PAYOUT STATISTICS
      // ========================================

      const pendingPayoutStatuses = new Set([
        PAYOUT_STATUSES.PENDING,
        PAYOUT_STATUSES.AWAITING_APPROVAL,
        PAYOUT_STATUSES.APPROVED,
        PAYOUT_STATUSES.PROCESSING
      ]);

      let pendingPayoutsCount = 0;
      let pendingPayoutsAmount = 0;
      let completedPayoutsAmount = 0;

      for (const row of payoutAgg || []) {
        const amount = Number(
          row.amount || 0
        );

        const count = Number(
          row.count || 0
        );

        if (
          pendingPayoutStatuses.has(row._id)
        ) {
          pendingPayoutsCount += count;
          pendingPayoutsAmount += amount;

        } else if (
          row._id === PAYOUT_STATUSES.SUCCESSFUL
        ) {
          completedPayoutsAmount += amount;
        }
      }

      // ========================================
      // REVIEW STATISTICS - DEV 13
      //
      // Do not use potentially outdated stored
      // provider ratings as a fallback.
      //
      // If there are no published reviews,
      // both values must be zero.
      // ========================================

      const totalReviews = Number(
        reviewAgg?.[0]?.totalReviews || 0
      );

      const averageRating = Number(
        Number(
          reviewAgg?.[0]?.averageRating || 0
        ).toFixed(2)
      );

      // ========================================
      // DISPUTE STATISTICS
      // ========================================

      const openDisputes = Number(
        openDisputesAgg?.[0]?.total || 0
      );

      // ========================================
      // FORMAT BOOKING TRENDS
      // ========================================

      const bookingTrend = (
        bookingTrendAgg || []
      ).map((item) => ({
        label:
          groupByDay && item._id?.day

            ? `${
                MONTH_LABELS[
                  (item._id.month || 1) - 1
                ]
              } ${item._id.day}`

            : `${
                MONTH_LABELS[
                  (item._id?.month || 1) - 1
                ]
              } ${
                item._id?.year || ""
              }`.trim(),

        value: Number(item.count || 0)
      }));

      // ========================================
      // FORMAT RECENT BOOKINGS
      // ========================================

      const recentBookings =
        prioritizedBookingsRaw.map((booking) => {
          const schedule =
            scheduleByBookingId.get(
              String(booking._id)
            );

          const customerFirstName =
            booking.customer_id
              ?.profile_details?.first_name ||

            booking.customer_id
              ?.user_id?.first_name ||

            "";

          const customerLastName =
            booking.customer_id
              ?.profile_details?.last_name ||

            booking.customer_id
              ?.user_id?.last_name ||

            "";

          const customerName =
            `${customerFirstName} ${customerLastName}`.trim() ||
            "Customer";

          return {
            _id: String(booking._id),

            booking_reference:
              booking.booking_reference || "",

            booking_status:
              booking.booking_status || "",

            service_name:
              booking.service_id?.name ||
              "Service",

            customer_name: customerName,

            city:
              booking.service_location?.city ||
              "",

            total_amount: Number(
              booking.total_amount || 0
            ),

            currency:
              booking.currency || "LKR",

            scheduled_start:
              schedule?.scheduled_start ||
              null,

            created_at:
              booking.created_at ||
              booking.requested_at ||
              null
          };
        });

      // ========================================
      // FORMAT RECENT PUBLISHED REVIEWS
      // ========================================

      const recentReviews = (
        recentReviewsRaw || []
      ).map((review) => ({
        _id: String(review._id),

        rating_value: Number(
          review.rating_value || 0
        ),

        review_text:
          review.review_text || "",

        service_name:
          review.service_id?.name ||
          "Service",

        submitted_at:
          review.submitted_at ||
          review.created_at ||
          null
      }));

      // ========================================
      // FINAL DASHBOARD RESPONSE
      // ========================================

      return {
        period,

        profile: {
          providerId: String(provider._id),

          displayName: resolveDisplayName(
            provider,
            user
          ),

          providerType:
            provider.provider_type ||
            PROVIDER_TYPES.INDIVIDUAL,

          profileImage:
            user?.profile_image ||
            null,

          city: (
            provider.coverage_area?.cities ||
            []
          )[0] || null,

          profileCompleted: Boolean(
            provider.profile_completed
          ),

          accountStatus:
            provider.account_status ||
            user?.account_status ||
            PROVIDER_ACCOUNT_STATUSES.PENDING,

          verificationStatus:
            verificationLabel(provider),

          verificationRejectionReason:
            provider.verification_rejection_reason ||
            null
        },

        kpis: {
          totalBookings,
          pendingRequests,
          activeJobs,
          completedJobs,
          cancelledOrRejected,
          completionRate,
          totalServices,
          activeServices,
          totalEarnings,
          availableEarnings,
          pendingEarnings,
          paidOutEarnings,
          pendingPayoutsCount,
          pendingPayoutsAmount,
          completedPayoutsAmount,
          averageRating,
          totalReviews,
          openDisputes
        },

        bookingStatusBreakdown: (
          bookingStatusAgg || []
        ).map((item) => ({
          status: item._id || "Unknown",

          count: Number(
            item.count || 0
          )
        })),

        bookingTrend,
        recentBookings,
        recentReviews,

        generatedAt:
          new Date().toISOString()
      };
    }
  );
}

// ========================================
// EXPORTS
// ========================================

module.exports = {
  getProviderDashboardSummary,
  verificationLabel,
  normalizePeriod
};
