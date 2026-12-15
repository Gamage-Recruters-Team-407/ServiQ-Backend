const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createServiceService } = require("../src/services/serviceService");
const {
  createServiceSchema,
  listServicesQuerySchema
} = require("../src/validations/serviceValidation");
const { isValidServiceTransition } = require("../src/constants/serviceTransitions");
const {
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  USER_ROLES
} = require("../src/constants/enums");

const CAT_ID = new mongoose.Types.ObjectId().toString();
const PROV_1_ID = new mongoose.Types.ObjectId().toString();
const PROV_2_ID = new mongoose.Types.ObjectId().toString();
const USER_1_ID = new mongoose.Types.ObjectId().toString();
const USER_2_ID = new mongoose.Types.ObjectId().toString();
const ADMIN_ID = new mongoose.Types.ObjectId().toString();
const SVC_1_ID = new mongoose.Types.ObjectId().toString();

function makeServiceDoc(overrides = {}) {
  const doc = {
    _id: overrides._id || SVC_1_ID,
    provider_id: PROV_1_ID,
    catalog_service_id: null,
    is_catalog_template: false,
    category_id: CAT_ID,
    name: "Deep Home Cleaning",
    description: "Full house deep cleaning service with eco products.",
    price: { amount: 4500, currency: "LKR", pricing_type: "Fixed" },
    coverage: { coverage_area: "Kandy", supported_locations: ["Kandy"], radius_km: 15 },
    status: SERVICE_STATUSES.ACTIVE,
    duration_minutes: 120,
    images: [],
    availability_info: "Mon-Sat 8am-6pm",
    ...overrides,
    save: async function () {
      return this;
    },
    toObject: function () {
      const { save, toObject, ...rest } = this;
      return rest;
    }
  };
  return doc;
}

describe("Service Validators & Transitions", () => {
  it("validates createServiceSchema and rejects invalid prices or ranges", () => {
    const valid = createServiceSchema.safeParse({
      name: "AC Servicing",
      description: "Full indoor and outdoor unit cleaning & checkup.",
      category_id: CAT_ID,
      price: { amount: 3500, currency: "lkr", pricing_type: "Fixed" }
    });
    assert.equal(valid.success, true);
    assert.equal(valid.data.price.currency, "LKR");

    const badRange = listServicesQuerySchema.safeParse({ min_price: 5000, max_price: 1000 });
    assert.equal(badRange.success, false);
  });

  it("restricts restoring Archived services to Administrator role only", () => {
    assert.equal(
      isValidServiceTransition(SERVICE_STATUSES.ARCHIVED, SERVICE_STATUSES.INACTIVE, USER_ROLES.PROVIDER),
      false
    );
    assert.equal(
      isValidServiceTransition(SERVICE_STATUSES.ARCHIVED, SERVICE_STATUSES.INACTIVE, USER_ROLES.ADMIN),
      true
    );
    assert.equal(
      isValidServiceTransition(SERVICE_STATUSES.ACTIVE, SERVICE_STATUSES.TEMPORARILY_UNAVAILABLE, USER_ROLES.PROVIDER),
      true
    );
  });
});

describe("Service Catalogue & Provider Offerings Service", () => {
  it("blocks an unverified provider from publishing an Active service, but allows Inactive draft", async () => {
    const unverifiedProvider = {
      _id: PROV_1_ID,
      user_id: USER_1_ID,
      account_status: PROVIDER_ACCOUNT_STATUSES.PENDING,
      verification_status: PROVIDER_VERIFICATION_STATUSES.PENDING
    };

    const service = createServiceService({
      ServiceCategory: {
        findById: async () => ({ _id: CAT_ID, status: CATEGORY_STATUSES.ACTIVE })
      },
      Provider: {
        findOne: async () => unverifiedProvider
      },
      Service: {
        findOne: async () => null,
        create: async (payload) => makeServiceDoc(payload)
      }
    });

    const requester = { _id: USER_1_ID, user_role: USER_ROLES.PROVIDER };
    const basePayload = {
      name: "Pipe Leak Repair",
      description: "Fast residential pipe leak detection and repair.",
      category_id: CAT_ID,
      price: { amount: 2500, currency: "LKR", pricing_type: "Fixed" }
    };

    await assert.rejects(
      () => service.createService({ ...basePayload, status: SERVICE_STATUSES.ACTIVE }, requester),
      (err) => err.statusCode === 403 && err.code === "PROVIDER_NOT_ELIGIBLE"
    );

    const draft = await service.createService(
      { ...basePayload, status: SERVICE_STATUSES.INACTIVE },
      requester
    );
    assert.equal(draft.status, SERVICE_STATUSES.INACTIVE);
  });

  it("prevents a provider from modifying another provider's service", async () => {
    const otherService = makeServiceDoc({ _id: SVC_1_ID, provider_id: PROV_2_ID });

    const service = createServiceService({
      Service: { findById: async () => otherService },
      Provider: {
        findOne: async () => ({
          _id: PROV_1_ID,
          user_id: USER_1_ID,
          account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
          verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
        })
      }
    });

    await assert.rejects(
      () =>
        service.updateService(
          SVC_1_ID,
          { name: "Hijacked Service" },
          { _id: USER_1_ID, user_role: USER_ROLES.PROVIDER }
        ),
      (err) => err.statusCode === 403 && err.code === "FORBIDDEN"
    );
  });

  it("allows Admin to create a catalogue template service and records audit log", async () => {
    const auditLogs = [];
    const service = createServiceService({
      ServiceCategory: {
        findById: async () => ({ _id: CAT_ID, status: CATEGORY_STATUSES.ACTIVE })
      },
      Service: {
        findOne: async () => null,
        create: async (payload) => makeServiceDoc({ _id: SVC_1_ID, ...payload })
      },
      recordAuditLog: async (entry) => auditLogs.push(entry)
    });

    const created = await service.createService(
      {
        name: "Electrical Safety Inspection",
        description: "Comprehensive residential wiring and breaker inspection.",
        category_id: CAT_ID,
        price: { amount: 2500, currency: "LKR", pricing_type: "Fixed" }
      },
      { _id: ADMIN_ID, user_role: USER_ROLES.ADMIN }
    );

    assert.equal(created.is_catalog_template, true);
    assert.equal(created.provider_id, null);
    assert.equal(auditLogs[0].action, "CREATE_SERVICE");
  });

  it("soft-archives a service instead of hard-deleting when bookings exist", async () => {
    const doc = makeServiceDoc({ _id: SVC_1_ID, provider_id: PROV_1_ID });
    let deletedCalled = false;

    const service = createServiceService({
      Service: {
        findById: async () => doc,
        countDocuments: async () => 0,
        deleteOne: async () => {
          deletedCalled = true;
        }
      },
      Provider: {
        findOne: async () => ({ _id: PROV_1_ID, user_id: USER_1_ID })
      },
      Booking: {
        countDocuments: async () => 3
      }
    });

    const res = await service.deleteService(SVC_1_ID, {
      _id: USER_1_ID,
      user_role: USER_ROLES.PROVIDER
    });

    assert.equal(res.archived, true);
    assert.equal(res.deleted, false);
    assert.equal(doc.status, SERVICE_STATUSES.ARCHIVED);
    assert.equal(deletedCalled, false);
  });

  it("logs UPDATE_SERVICE_STATUS when Admin changes status", async () => {
    const doc = makeServiceDoc({ _id: SVC_1_ID, status: SERVICE_STATUSES.ACTIVE });
    const auditLogs = [];

    const service = createServiceService({
      Service: { findById: async () => doc },
      recordAuditLog: async (entry) => auditLogs.push(entry)
    });

    const updated = await service.updateServiceStatus(
      SVC_1_ID,
      { status: SERVICE_STATUSES.INACTIVE, reason: "Policy review" },
      { _id: ADMIN_ID, user_role: USER_ROLES.ADMIN }
    );

    assert.equal(updated.status, SERVICE_STATUSES.INACTIVE);
    assert.equal(auditLogs[0].action, "UPDATE_SERVICE_STATUS");
  });

  it("returns Dev 7 booking adapter shape from getServiceForBooking and respects inactive category", async () => {
    const activeDoc = makeServiceDoc({
      _id: SVC_1_ID,
      provider_id: PROV_1_ID,
      category_id: { _id: CAT_ID, status: CATEGORY_STATUSES.INACTIVE },
      status: SERVICE_STATUSES.ACTIVE
    });

    const service = createServiceService({
      Service: {
        findById: () => ({
          populate: async () => activeDoc
        })
      }
    });

    const adapterResult = await service.getServiceForBooking(SVC_1_ID);
    assert.equal(adapterResult.id, SVC_1_ID);
    assert.equal(adapterResult.provider_id, PROV_1_ID);
    assert.equal(adapterResult.status, SERVICE_STATUSES.INACTIVE);
    assert.equal(adapterResult.price.amount, 4500);
    assert.equal(adapterResult.duration_minutes, 120);
  });
});
