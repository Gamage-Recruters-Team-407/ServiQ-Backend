const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  listServicesQuerySchema,
  updateServiceStatusSchema,
  listCategoriesQuerySchema,
  updateCategoryStatusSchema
} = require("../src/validators/admin.validator");
const {
  listServices,
  updateServiceStatus,
  listCategories,
  updateCategoryStatus
} = require("../src/services/adminServiceOversight.service");
const { SERVICE_STATUSES, CATEGORY_STATUSES, AUDIT_OUTCOMES } = require("../src/constants/enums");

describe("Admin Service & Category Oversight", () => {
  it("validates query and status update schemas for services and categories", () => {
    const svcQuery = listServicesQuerySchema.parse({});
    assert.equal(svcQuery.page, 1);
    assert.equal(svcQuery.limit, 20);
    assert.equal(svcQuery.sortOrder, "desc");

    const catQuery = listCategoriesQuerySchema.parse({});
    assert.equal(catQuery.page, 1);
    assert.equal(catQuery.limit, 50);

    assert.equal(
      updateServiceStatusSchema.safeParse({
        status: SERVICE_STATUSES.TEMPORARILY_UNAVAILABLE,
        reason: "Provider unavailable"
      }).success,
      true
    );
    assert.equal(
      updateServiceStatusSchema.safeParse({ status: "InvalidStatus", reason: "ok" }).success,
      false
    );
    assert.equal(
      updateCategoryStatusSchema.safeParse({ status: CATEGORY_STATUSES.INACTIVE, reason: "No" }).success,
      false
    );
  });

  it("lists services with providerName, categoryName, bookingsCount, and summary", async () => {
    const sampleServices = [
      {
        _id: "svc-1",
        name: "Pipe Leak Repair",
        status: SERVICE_STATUSES.ACTIVE,
        category_id: { _id: "cat-1", name: "Plumbing", slug: "plumbing", status: "Active" },
        provider_id: {
          _id: "prov-1",
          business_information: { business_name: "AquaFix" },
          user_id: { first_name: "Kamal", last_name: "Perera", email: "kamal@serviq.lk" }
        },
        price: { amount: 2500, currency: "LKR", pricing_type: "Fixed" }
      }
    ];

    const ServiceModel = {
      find() {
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
            return sampleServices;
          }
        };
      },
      async countDocuments(filter) {
        if (filter.status === SERVICE_STATUSES.ACTIVE) return 1;
        if (filter.status) return 0;
        return 1;
      }
    };

    const BookingModel = {
      async aggregate() {
        return [{ _id: "svc-1", count: 14 }];
      }
    };

    const result = await listServices({}, { ServiceModel, BookingModel });
    assert.equal(result.services.length, 1);
    assert.equal(result.services[0].providerName, "AquaFix");
    assert.equal(result.services[0].categoryName, "Plumbing");
    assert.equal(result.services[0].bookingsCount, 14);
    assert.equal(result.summary.activeCount, 1);
    assert.equal(result.summary.total, 1);
  });

  it("updates service status, throws 404 if missing, and writes AuditLog", async () => {
    const MissingServiceModel = {
      async findById() {
        return null;
      }
    };
    await assert.rejects(
      () =>
        updateServiceStatus(
          { serviceId: "507f1f77bcf86cd799439011", status: SERVICE_STATUSES.ARCHIVED, reason: "Policy" },
          { ServiceModel: MissingServiceModel, transaction: (operation) => operation({}) }
        ),
      (err) => err.statusCode === 404
    );

    const auditCalls = [];
    const session = {};
    let saved = false;
    const serviceDoc = {
      _id: "svc-1",
      status: SERVICE_STATUSES.ACTIVE,
      async save(options) {
        assert.equal(options.session, session);
        saved = true;
      }
    };
    const ServiceModel = {
      async findById() {
        return serviceDoc;
      }
    };

    const updated = await updateServiceStatus(
      {
        serviceId: "svc-1",
        status: SERVICE_STATUSES.INACTIVE,
        reason: "Non-compliant listing",
        req: { user: { id: "admin-1", user_role: "Administrator" } }
      },
      {
        ServiceModel,
        transaction: (operation) => operation(session),
        auditLogger: async (payload) => {
          auditCalls.push(payload);
        }
      }
    );

    assert.equal(saved, true);
    assert.equal(updated.status, SERVICE_STATUSES.INACTIVE);
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].action, "UPDATE_SERVICE_STATUS");
    assert.equal(auditCalls[0].session, session);
    assert.deepEqual(auditCalls[0].previousState, { status: SERVICE_STATUSES.ACTIVE });
    assert.deepEqual(auditCalls[0].newState, { status: SERVICE_STATUSES.INACTIVE });
    assert.equal(auditCalls[0].reason, "Non-compliant listing");
    assert.equal(auditCalls[0].outcome, AUDIT_OUTCOMES.SUCCESS);
  });

  it("lists categories with service counts and updates category status with AuditLog", async () => {
    const CategoryModel = {
      find() {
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
            return [
              {
                _id: "cat-1",
                name: "Plumbing",
                slug: "plumbing",
                status: CATEGORY_STATUSES.ACTIVE,
                parent_category_id: null
              }
            ];
          }
        };
      },
      async countDocuments(filter) {
        if (filter.status === CATEGORY_STATUSES.ACTIVE) return 1;
        if (filter.status === CATEGORY_STATUSES.INACTIVE) return 0;
        return 1;
      },
      async findById() {
        return {
          _id: "cat-1",
          status: CATEGORY_STATUSES.ACTIVE,
          async save() {}
        };
      }
    };

    const ServiceModel = {
      async aggregate() {
        return [{ _id: "cat-1", count: 8 }];
      }
    };

    const listResult = await listCategories({}, { CategoryModel, ServiceModel });
    assert.equal(listResult.categories.length, 1);
    assert.equal(listResult.categories[0].servicesCount, 8);
    assert.equal(listResult.summary.activeCount, 1);

    const auditCalls = [];
    const updatedCat = await updateCategoryStatus(
      {
        categoryId: "cat-1",
        status: CATEGORY_STATUSES.INACTIVE,
        reason: "Seasonal pause",
        req: { user: { id: "admin-1", user_role: "Administrator" } }
      },
      {
        CategoryModel,
        transaction: (operation) => operation({}),
        auditLogger: async (payload) => {
          auditCalls.push(payload);
        }
      }
    );

    assert.equal(updatedCat.status, CATEGORY_STATUSES.INACTIVE);
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].action, "UPDATE_CATEGORY_STATUS");
    assert.equal(auditCalls[0].resourceType, "ServiceCategory");
  });
});
