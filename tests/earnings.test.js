const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
  createEarningsService,
  computeCommissionCents,
  resolveDateWindow,
  escapeCsvCell
} = require("../src/services/earnings.service");
const {
  USER_ROLES,
  PAYMENT_STATUSES,
  COMMISSION_TYPES,
  COMMISSION_STATUSES,
  EARNINGS_STATUSES,
  BOOKING_STATUSES,
  SERVICE_COMPLETION_STATUSES,
  NOTIFICATION_EVENT_TYPES
} = require("../src/constants/enums");

function oid() {
  return new mongoose.Types.ObjectId();
}

function makeQueryMock(result) {
  return {
    sort() {
      return this;
    },
    select() {
      return this;
    },
    skip() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => result,
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    }
  };
}

function createEarningsServiceWithoutNotifications(dependencies = {}) {
  return createEarningsService({
    notificationService: { notify: async () => null },
    ...dependencies
  });
}

describe("Earnings Service (Dev15)", () => {
  describe("Pure helpers", () => {
    it("computes percentage and fixed commissions in integer cents", () => {
      assert.equal(
        computeCommissionCents(40000, {
          commission_type: COMMISSION_TYPES.PERCENTAGE,
          rate_or_fixed_amount: 15
        }),
        600000
      );

      assert.equal(
        computeCommissionCents(1000, {
          commission_type: COMMISSION_TYPES.FIXED,
          rate_or_fixed_amount: 250
        }),
        25000
      );

      // Fixed commission is capped at gross amount
      assert.equal(
        computeCommissionCents(100, {
          commission_type: COMMISSION_TYPES.FIXED,
          rate_or_fixed_amount: 500
        }),
        10000
      );
    });

    it("throws when commission rule is missing", () => {
      assert.throws(
        () => computeCommissionCents(1000, null),
        (err) => err.code === "COMMISSION_RULE_NOT_FOUND" && err.statusCode === 422
      );
    });

    it("rejects invalid custom date range", () => {
      assert.throws(
        () =>
          resolveDateWindow({
            period: "custom",
            from: new Date("2026-10-20"),
            to: new Date("2026-10-10")
          }),
        (err) => err.code === "INVALID_DATE_RANGE" && err.statusCode === 400
      );
    });

    it("escapes CSV formula injection safely", () => {
      assert.equal(escapeCsvCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
      assert.equal(escapeCsvCell('AC, "Service"'), '"AC, ""Service"""');
    });
  });

  describe("calculateEarningsForPayment", () => {
    it("calculates net earnings and sets status Available when service is completed", async () => {
      const providerId = oid();
      const bookingId = oid();
      const paymentId = oid();
      const serviceId = oid();
      const categoryId = oid();
      const ruleId = oid();
      const commissionId = oid();
      const providerUserId = oid();

      let createdEarnings = null;
      const notifications = [];

      const service = createEarningsService({
        EarningsModel: {
          findOne: async () => null,
          find: () => makeQueryMock([]),
          create: async (doc) => {
            createdEarnings = { _id: oid(), ...doc, created_at: new Date(), updated_at: new Date() };
            return createdEarnings;
          }
        },
        PaymentModel: {
          findById: async () => ({
            _id: paymentId,
            booking_id: bookingId,
            provider_id: providerId,
            amount: 40000,
            currency: "LKR",
            payment_status: PAYMENT_STATUSES.SUCCESSFUL,
            payment_datetime: new Date()
          }),
          find: () => makeQueryMock([])
        },
        BookingModel: {
          findById: async () => ({
            _id: bookingId,
            provider_id: providerId,
            service_id: serviceId,
            booking_status: BOOKING_STATUSES.COMPLETED,
            currency: "LKR"
          }),
          find: () => makeQueryMock([])
        },
        ProviderModel: {
          findById: async () => ({ _id: providerId, user_id: providerUserId }),
          find: () => makeQueryMock([])
        },
        ServiceModel: {
          findById: async () => ({ _id: serviceId, category_id: categoryId, name: "DB Panel" }),
          find: () => makeQueryMock([])
        },
        CommissionModel: {
          findOne: async () => null,
          create: async (doc) => ({ _id: commissionId, ...doc }),
          find: () => makeQueryMock([])
        },
        CommissionRuleModel: {
          findOne: () =>
            makeQueryMock({
              _id: ruleId,
              rule_name: "Standard 15%",
              commission_type: COMMISSION_TYPES.PERCENTAGE,
              rate_or_fixed_amount: 15
            }),
          find: () => makeQueryMock([])
        },
        DisputeModel: {
          findOne: () => makeQueryMock(null),
          find: () => makeQueryMock([])
        },
        ServiceCompletionModel: {
          findOne: () => makeQueryMock({ current_status: SERVICE_COMPLETION_STATUSES.COMPLETED }),
          find: () => makeQueryMock([])
        },
        ServiceCategoryModel: { find: () => makeQueryMock([]) },
        CustomerModel: { find: () => makeQueryMock([]) },
        UserModel: { find: () => makeQueryMock([]) },
        PayoutModel: { find: () => makeQueryMock([]) },
        auditLogger: async () => ({}),
        notificationService: { notify: async (payload) => notifications.push(payload) }
      });

      const result = await service.calculateEarningsForPayment(paymentId);
      assert.equal(result.already_exists, false);
      assert.equal(createdEarnings.transaction_amount, 40000);
      assert.equal(createdEarnings.commission_amount, 6000);
      assert.equal(createdEarnings.earnings_amount, 34000);
      assert.equal(createdEarnings.earnings_status, EARNINGS_STATUSES.AVAILABLE);
      assert.deepEqual(notifications, [{
        recipientId: providerUserId,
        eventType: NOTIFICATION_EVENT_TYPES.EARNINGS_UPDATE,
        relatedRecordId: String(createdEarnings._id),
        title: "Earnings recorded",
        message: "New earnings were recorded from a successful payment."
      }]);
    });

    it("puts earnings On Hold when an open dispute exists", async () => {
      const providerId = oid();
      const bookingId = oid();
      const paymentId = oid();
      const commissionId = oid();

      let createdEarnings = null;

      const service = createEarningsServiceWithoutNotifications({
        EarningsModel: {
          findOne: async () => null,
          find: () => makeQueryMock([]),
          create: async (doc) => {
            createdEarnings = { _id: oid(), ...doc, created_at: new Date(), updated_at: new Date() };
            return createdEarnings;
          }
        },
        PaymentModel: {
          findById: async () => ({
            _id: paymentId,
            booking_id: bookingId,
            provider_id: providerId,
            amount: 10000,
            currency: "LKR",
            payment_status: PAYMENT_STATUSES.SUCCESSFUL
          }),
          find: () => makeQueryMock([])
        },
        BookingModel: {
          findById: async () => ({
            _id: bookingId,
            provider_id: providerId,
            service_id: oid(),
            booking_status: BOOKING_STATUSES.COMPLETED
          }),
          find: () => makeQueryMock([])
        },
        ProviderModel: {
          findById: async () => ({ _id: providerId, user_id: oid() }),
          find: () => makeQueryMock([])
        },
        ServiceModel: {
          findById: async () => ({ _id: oid(), category_id: null }),
          find: () => makeQueryMock([])
        },
        CommissionModel: {
          findOne: async () => ({
            _id: commissionId,
            rule_id: oid(),
            commission_amount: 1000,
            commission_rate: 10,
            commission_status: COMMISSION_STATUSES.CALCULATED
          }),
          find: () => makeQueryMock([])
        },
        CommissionRuleModel: { find: () => makeQueryMock([]) },
        DisputeModel: {
          findOne: () => makeQueryMock({ _id: oid(), dispute_status: "Under Review" }),
          find: () => makeQueryMock([])
        },
        ServiceCompletionModel: { find: () => makeQueryMock([]) },
        ServiceCategoryModel: { find: () => makeQueryMock([]) },
        CustomerModel: { find: () => makeQueryMock([]) },
        UserModel: { find: () => makeQueryMock([]) },
        PayoutModel: { find: () => makeQueryMock([]) }
      });

      const result = await service.calculateEarningsForPayment(paymentId);
      assert.equal(result.already_exists, false);
      assert.equal(createdEarnings.earnings_status, EARNINGS_STATUSES.ON_HOLD);
      assert.equal(createdEarnings.earnings_amount, 9000);
    });

    it("rejects non-successful payments", async () => {
      const paymentId = oid();
      const service = createEarningsServiceWithoutNotifications({
        EarningsModel: { findOne: async () => null },
        PaymentModel: {
          findById: async () => ({
            _id: paymentId,
            payment_status: PAYMENT_STATUSES.FAILED
          })
        }
      });

      await assert.rejects(
        () => service.calculateEarningsForPayment(paymentId),
        (err) => err.code === "PAYMENT_NOT_ELIGIBLE" && err.statusCode === 409
      );
    });
  });

  describe("Access control & status transitions", () => {
    it("blocks a provider from viewing another provider's earnings", async () => {
      const ownProviderId = oid();
      const otherProviderId = oid();
      const userId = oid();

      const service = createEarningsServiceWithoutNotifications({
        ProviderModel: {
          findOne: async () => ({ _id: ownProviderId, user_id: userId })
        }
      });

      await assert.rejects(
        () =>
          service.resolveProviderForRequest(String(otherProviderId), {
            _id: userId,
            user_role: USER_ROLES.PROVIDER
          }),
        (err) => err.code === "FORBIDDEN" && err.statusCode === 403
      );
    });

    it("blocks invalid status transitions in admin update", async () => {
      const earningId = oid();
      const service = createEarningsServiceWithoutNotifications({
        EarningsModel: {
          findById: async () => ({
            _id: earningId,
            earnings_status: EARNINGS_STATUSES.REVERSED
          })
        }
      });

      await assert.rejects(
        () =>
          service.updateEarningsStatusAdmin(
            earningId,
            { status: EARNINGS_STATUSES.AVAILABLE },
            { _id: oid(), user_role: USER_ROLES.ADMIN }
          ),
        (err) => err.code === "INVALID_STATUS_TRANSITION" && err.statusCode === 400
      );
    });
  });
});
