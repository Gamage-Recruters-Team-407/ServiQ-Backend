const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
  createCategoryService,
  toSlug,
  buildCategoryTree
} = require("../src/services/categoryService");
const {
  createCategorySchema,
  updateCategorySchema,
  updateCategoryStatusSchema,
  listCategoriesQuerySchema
} = require("../src/validations/categoryValidation");
const { CATEGORY_STATUSES, USER_ROLES } = require("../src/constants/enums");

const OID_1 = new mongoose.Types.ObjectId().toString();
const OID_2 = new mongoose.Types.ObjectId().toString();
const OID_3 = new mongoose.Types.ObjectId().toString();

function makeCategoryDoc(overrides = {}) {
  const doc = {
    _id: overrides._id || new mongoose.Types.ObjectId().toString(),
    name: "Home Maintenance",
    slug: "home-maintenance",
    description: "General home repair services",
    parent_category_id: null,
    status: CATEGORY_STATUSES.ACTIVE,
    icon_url: null,
    image_url: null,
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

describe("Category Validators & Helpers", () => {
  it("validates createCategorySchema and applies defaults", () => {
    const parsed = createCategorySchema.parse({ name: "  Plumbing  " });
    assert.equal(parsed.name, "Plumbing");
    assert.equal(parsed.status, CATEGORY_STATUSES.ACTIVE);

    assert.equal(createCategorySchema.safeParse({ name: "A" }).success, false);
  });

  it("requires at least one field in updateCategorySchema", () => {
    assert.equal(updateCategorySchema.safeParse({}).success, false);
    assert.equal(updateCategorySchema.safeParse({ name: "Electrical" }).success, true);
  });

  it("validates updateCategoryStatusSchema and listCategoriesQuerySchema", () => {
    assert.equal(
      updateCategoryStatusSchema.safeParse({ status: CATEGORY_STATUSES.INACTIVE }).success,
      true
    );
    assert.equal(
      updateCategoryStatusSchema.safeParse({ status: "Archived" }).success,
      false
    );
    const query = listCategoriesQuerySchema.parse({ tree: "true", include_inactive: "1" });
    assert.equal(query.tree, true);
    assert.equal(query.include_inactive, true);
    assert.equal(query.page, 1);
  });

  it("generates slugs and builds nested category trees", () => {
    assert.equal(toSlug("AC & Refrigeration Repairs!"), "ac-refrigeration-repairs");
    const tree = buildCategoryTree([
      { id: OID_1, name: "Home", parent_category_id: null },
      { id: OID_2, name: "Plumbing", parent_category_id: OID_1 }
    ]);
    assert.equal(tree.length, 1);
    assert.equal(tree[0].children.length, 1);
    assert.equal(tree[0].children[0].name, "Plumbing");
  });
});

describe("Category Service", () => {
  it("creates a category and records CREATE_CATEGORY audit log", async () => {
    const auditLogs = [];
    const mockCategoryModel = {
      findOne: async () => null,
      create: async (payload) => makeCategoryDoc({ _id: OID_1, ...payload })
    };

    const service = createCategoryService({
      ServiceCategory: mockCategoryModel,
      recordAuditLog: async (entry) => auditLogs.push(entry)
    });

    const created = await service.createCategory({ name: "Plumbing", description: "Pipes & taps" });
    assert.equal(created.name, "Plumbing");
    assert.equal(created.slug, "plumbing");
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].action, "CREATE_CATEGORY");
  });

  it("prevents duplicate category creation with 409 DUPLICATE_CATEGORY", async () => {
    const mockCategoryModel = {
      findOne: async () => makeCategoryDoc({ name: "Plumbing", slug: "plumbing" })
    };

    const service = createCategoryService({
      ServiceCategory: mockCategoryModel,
      recordAuditLog: async () => {}
    });

    await assert.rejects(
      () => service.createCategory({ name: "plumbing" }),
      (err) => err.statusCode === 409 && err.code === "DUPLICATE_CATEGORY"
    );
  });

  it("prevents circular category hierarchy when updating parent", async () => {
    const parent = makeCategoryDoc({ _id: OID_1, name: "Home", parent_category_id: null });
    const child = makeCategoryDoc({ _id: OID_2, name: "Plumbing", parent_category_id: OID_1 });
    const byId = new Map([
      [OID_1, parent],
      [OID_2, child]
    ]);

    const mockCategoryModel = {
      findById: async (id) => byId.get(String(id)) || null,
      findOne: async () => null
    };

    const service = createCategoryService({
      ServiceCategory: mockCategoryModel,
      recordAuditLog: async () => {}
    });

    await assert.rejects(
      () => service.updateCategory(OID_1, { parent_category_id: OID_2 }),
      (err) => err.statusCode === 400 && err.code === "CIRCULAR_CATEGORY_HIERARCHY"
    );
  });

  it("updates category status and logs UPDATE_CATEGORY_STATUS", async () => {
    const doc = makeCategoryDoc({ _id: OID_1, status: CATEGORY_STATUSES.ACTIVE });
    const auditLogs = [];

    const service = createCategoryService({
      ServiceCategory: { findById: async () => doc },
      recordAuditLog: async (entry) => auditLogs.push(entry)
    });

    const updated = await service.updateCategoryStatus(OID_1, {
      status: CATEGORY_STATUSES.INACTIVE,
      reason: "Temporarily retired"
    });
    assert.equal(updated.status, CATEGORY_STATUSES.INACTIVE);
    assert.equal(auditLogs[0].action, "UPDATE_CATEGORY_STATUS");
  });

  it("blocks activating a subcategory whose parent is Inactive", async () => {
    const inactiveParent = makeCategoryDoc({ _id: OID_1, status: CATEGORY_STATUSES.INACTIVE });
    const child = makeCategoryDoc({
      _id: OID_2,
      parent_category_id: OID_1,
      status: CATEGORY_STATUSES.INACTIVE
    });
    const map = new Map([
      [OID_1, inactiveParent],
      [OID_2, child]
    ]);

    const service = createCategoryService({
      ServiceCategory: { findById: async (id) => map.get(String(id)) || null },
      recordAuditLog: async () => {}
    });

    await assert.rejects(
      () => service.updateCategoryStatus(OID_2, { status: CATEGORY_STATUSES.ACTIVE }),
      (err) => err.statusCode === 400 && err.code === "INACTIVE_PARENT_CATEGORY"
    );
  });

  it("refuses deleting a category referenced by services or commission rules", async () => {
    const doc = makeCategoryDoc({ _id: OID_3 });
    const service = createCategoryService({
      ServiceCategory: {
        findById: async () => doc,
        countDocuments: async () => 0
      },
      Service: { countDocuments: async () => 2 },
      CommissionRule: { countDocuments: async () => 0 },
      recordAuditLog: async () => {}
    });

    await assert.rejects(
      () => service.deleteCategory(OID_3),
      (err) => err.statusCode === 409 && err.code === "CATEGORY_IN_USE"
    );
  });

  it("restricts non-admin listCategories to Active categories only", async () => {
    let capturedFilter = null;
    const mockCategoryModel = {
      find: (filter) => {
        capturedFilter = filter;
        return {
          populate: () => ({
            sort: () => ({
              skip: () => ({
                limit: async () => [makeCategoryDoc({ _id: OID_1 })]
              })
            })
          })
        };
      },
      countDocuments: async () => 1
    };

    const service = createCategoryService({
      ServiceCategory: mockCategoryModel,
      Service: { aggregate: async () => [] }
    });

    await service.listCategories({}, { user_role: USER_ROLES.CUSTOMER });
    assert.equal(capturedFilter.status, CATEGORY_STATUSES.ACTIVE);
  });
});
