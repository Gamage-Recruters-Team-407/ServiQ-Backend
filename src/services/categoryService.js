const mongoose = require("mongoose");
const ServiceCategory = require("../models/ServiceCategory");
const Service = require("../models/Service");
const CommissionRule = require("../models/CommissionRule");
const AuditLog = require("../models/AuditLog");
const AppError = require("../utils/AppError");
const { recordAuditLog } = require("../utils/auditLogger");
const {
  CATEGORY_STATUSES,
  SERVICE_STATUSES,
  USER_ROLES,
  AUDIT_EVENT_TYPES
} = require("../constants/enums");
const { isValidCategoryTransition } = require("../constants/serviceTransitions");

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toSlug(name = "") {
  return String(name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)+/g, "");
}

function toPlain(doc) {
  if (!doc) return null;
  return typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
}

function formatCategory(cat, extras = {}) {
  const plain = toPlain(cat);
  if (!plain) return null;
  const parent =
    plain.parent_category_id && typeof plain.parent_category_id === "object" && plain.parent_category_id._id
      ? {
          id: String(plain.parent_category_id._id),
          _id: String(plain.parent_category_id._id),
          name: plain.parent_category_id.name,
          slug: plain.parent_category_id.slug,
          status: plain.parent_category_id.status
        }
      : null;

  return {
    ...plain,
    id: String(plain._id),
    parent_category_id: parent
      ? parent.id
      : plain.parent_category_id
        ? String(plain.parent_category_id)
        : null,
    parent_category: parent,
    ...extras
  };
}

function buildCategoryTree(categories = []) {
  const byId = new Map();
  const roots = [];

  for (const cat of categories) {
    byId.set(cat.id, { ...cat, children: [] });
  }

  for (const node of byId.values()) {
    if (node.parent_category_id && byId.has(node.parent_category_id)) {
      byId.get(node.parent_category_id).children.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

function createCategoryService(deps = {}) {
  const CategoryModel = deps.ServiceCategory || ServiceCategory;
  const ServiceModel = deps.Service || Service;
  const CommissionRuleModel = deps.CommissionRule || CommissionRule;
  const AuditModel = deps.AuditLog || AuditLog;
  const auditFn = deps.recordAuditLog || recordAuditLog;

  async function ensureNoDuplicate(name, excludeId = null) {
    const slug = toSlug(name);
    const filter = {
      $or: [
        { name: new RegExp(`^${escapeRegex(name.trim())}$`, "i") },
        ...(slug ? [{ slug }] : [])
      ]
    };
    if (excludeId) {
      filter._id = { $ne: excludeId };
    }
    const existing = await CategoryModel.findOne(filter);
    if (existing) {
      throw new AppError(
        `A service category named "${existing.name}" already exists.`,
        409,
        "DUPLICATE_CATEGORY"
      );
    }
    return slug;
  }

  async function validateParentCategory(parentId, currentCategoryId = null) {
    if (!parentId) return null;

    if (!mongoose.isValidObjectId(parentId)) {
      throw new AppError("Invalid parent category identifier.", 400, "INVALID_PARENT_CATEGORY");
    }

    if (currentCategoryId && String(parentId) === String(currentCategoryId)) {
      throw new AppError("A category cannot be its own parent.", 400, "CIRCULAR_CATEGORY_HIERARCHY");
    }

    const parent = await CategoryModel.findById(parentId);
    if (!parent) {
      throw new AppError("Parent category not found.", 404, "PARENT_CATEGORY_NOT_FOUND");
    }

    if (parent.status !== CATEGORY_STATUSES.ACTIVE) {
      throw new AppError(
        "Parent category must be Active to assign subcategories.",
        400,
        "INACTIVE_PARENT_CATEGORY"
      );
    }

    // Prevent circular hierarchy (e.g., setting a descendant as parent)
    if (currentCategoryId) {
      const visited = new Set([String(currentCategoryId)]);
      let cursor = parent;
      let depth = 0;
      while (cursor && depth < 20) {
        if (visited.has(String(cursor._id))) {
          throw new AppError(
            "Circular category hierarchy detected.",
            400,
            "CIRCULAR_CATEGORY_HIERARCHY"
          );
        }
        visited.add(String(cursor._id));
        if (!cursor.parent_category_id) break;
        cursor = await CategoryModel.findById(cursor.parent_category_id);
        depth += 1;
      }
    }

    return parent;
  }

  async function listCategories(query = {}, requester = null) {
    const isAdmin = requester?.user_role === USER_ROLES.ADMIN || requester?.role === USER_ROLES.ADMIN;
    const filter = {};

    if (!isAdmin) {
      filter.status = CATEGORY_STATUSES.ACTIVE;
    } else if (query.status) {
      filter.status = query.status;
    } else if (!query.include_inactive) {
      // Admin gets all statuses unless they explicitly filter by status;
      // keep all visible by default for Admin management tables.
    }

    if (query.parent_category_id === "root" || query.parent_category_id === "null") {
      filter.parent_category_id = null;
    } else if (query.parent_category_id) {
      filter.parent_category_id = query.parent_category_id;
    }

    const searchTerm = (query.search || query.q || "").trim();
    if (searchTerm) {
      const rx = new RegExp(escapeRegex(searchTerm), "i");
      filter.$or = [{ name: rx }, { description: rx }, { slug: rx }];
    }

    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
    const skip = (page - 1) * limit;
    const sortBy = query.sortBy || "name";
    const sortDir = query.sortOrder === "desc" ? -1 : 1;

    const [rows, total] = await Promise.all([
      CategoryModel.find(filter)
        .populate("parent_category_id", "name slug status")
        .sort({ [sortBy]: sortDir })
        .skip(skip)
        .limit(limit),
      CategoryModel.countDocuments(filter)
    ]);

    const categoryIds = rows.map((c) => c._id);
    const serviceCountsMap = new Map();

    if (categoryIds.length > 0 && typeof ServiceModel.aggregate === "function") {
      const matchStage = { category_id: { $in: categoryIds } };
      if (!isAdmin) {
        matchStage.status = SERVICE_STATUSES.ACTIVE;
      }
      const counts = await ServiceModel.aggregate([
        { $match: matchStage },
        {
          $group: {
            _id: "$category_id",
            total: { $sum: 1 },
            active: {
              $sum: { $cond: [{ $eq: ["$status", SERVICE_STATUSES.ACTIVE] }, 1, 0] }
            }
          }
        }
      ]);
      for (const row of counts) {
        serviceCountsMap.set(String(row._id), {
          service_count: row.total,
          active_service_count: row.active
        });
      }
    }

    const formatted = rows.map((cat) => {
      const counts = serviceCountsMap.get(String(cat._id)) || {
        service_count: 0,
        active_service_count: 0
      };
      return formatCategory(cat, counts);
    });

    const data = query.tree ? buildCategoryTree(formatted) : formatted;

    return {
      categories: data,
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1
      }
    };
  }

  async function getCategoryById(id, requester = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid category identifier.", 400, "INVALID_IDENTIFIER");
    }

    const isAdmin = requester?.user_role === USER_ROLES.ADMIN || requester?.role === USER_ROLES.ADMIN;
    const category = await CategoryModel.findById(id).populate(
      "parent_category_id",
      "name slug status"
    );

    if (!category || (!isAdmin && category.status !== CATEGORY_STATUSES.ACTIVE)) {
      throw new AppError("Service category not found.", 404, "CATEGORY_NOT_FOUND");
    }

    const childFilter = { parent_category_id: category._id };
    if (!isAdmin) childFilter.status = CATEGORY_STATUSES.ACTIVE;

    const serviceFilter = { category_id: category._id };
    if (!isAdmin) serviceFilter.status = SERVICE_STATUSES.ACTIVE;

    const [subcategories, serviceCount] = await Promise.all([
      CategoryModel.find(childFilter).sort({ name: 1 }),
      ServiceModel.countDocuments(serviceFilter)
    ]);

    return formatCategory(category, {
      service_count: serviceCount,
      subcategories: subcategories.map((sub) => formatCategory(sub))
    });
  }

  async function createCategory(data, req = null) {
    const slug = await ensureNoDuplicate(data.name);

    if (data.parent_category_id) {
      await validateParentCategory(data.parent_category_id);
    }

    const created = await CategoryModel.create({
      name: data.name.trim(),
      slug,
      description: data.description ?? "",
      parent_category_id: data.parent_category_id ?? null,
      status: data.status || CATEGORY_STATUSES.ACTIVE,
      icon_url: data.icon_url ?? null,
      image_url: data.image_url ?? null
    });

    await auditFn(
      {
        req,
        eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
        action: "CREATE_CATEGORY",
        resourceType: "ServiceCategory",
        resourceId: created._id,
        previousState: null,
        newState: {
          name: created.name,
          slug: created.slug,
          status: created.status,
          parent_category_id: created.parent_category_id
        }
      },
      AuditModel
    );

    return formatCategory(created, { service_count: 0 });
  }

  async function updateCategory(id, data, req = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid category identifier.", 400, "INVALID_IDENTIFIER");
    }

    const category = await CategoryModel.findById(id);
    if (!category) {
      throw new AppError("Service category not found.", 404, "CATEGORY_NOT_FOUND");
    }

    const previousState = {
      name: category.name,
      slug: category.slug,
      description: category.description,
      parent_category_id: category.parent_category_id,
      status: category.status
    };

    if (data.name !== undefined && data.name.trim() !== category.name) {
      const newSlug = await ensureNoDuplicate(data.name, category._id);
      category.name = data.name.trim();
      category.slug = newSlug;
    }

    if (data.parent_category_id !== undefined) {
      if (data.parent_category_id === null) {
        category.parent_category_id = null;
      } else {
        await validateParentCategory(data.parent_category_id, category._id);
        category.parent_category_id = data.parent_category_id;
      }
    }

    if (data.description !== undefined) category.description = data.description ?? "";
    if (data.icon_url !== undefined) category.icon_url = data.icon_url;
    if (data.image_url !== undefined) category.image_url = data.image_url;

    if (data.status !== undefined && data.status !== category.status) {
      if (!isValidCategoryTransition(category.status, data.status)) {
        throw new AppError("Invalid category status transition.", 400, "INVALID_STATUS_TRANSITION");
      }
      if (data.status === CATEGORY_STATUSES.ACTIVE && category.parent_category_id) {
        await validateParentCategory(category.parent_category_id, category._id);
      }
      category.status = data.status;
    }

    await category.save();

    await auditFn(
      {
        req,
        eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
        action: "UPDATE_CATEGORY",
        resourceType: "ServiceCategory",
        resourceId: category._id,
        previousState,
        newState: {
          name: category.name,
          slug: category.slug,
          description: category.description,
          parent_category_id: category.parent_category_id,
          status: category.status
        }
      },
      AuditModel
    );

    return formatCategory(category);
  }

  async function updateCategoryStatus(id, { status, reason = "" }, req = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid category identifier.", 400, "INVALID_IDENTIFIER");
    }

    const category = await CategoryModel.findById(id);
    if (!category) {
      throw new AppError("Service category not found.", 404, "CATEGORY_NOT_FOUND");
    }

    if (!isValidCategoryTransition(category.status, status)) {
      throw new AppError(
        `Cannot transition category status from ${category.status} to ${status}.`,
        400,
        "INVALID_STATUS_TRANSITION"
      );
    }

    if (status === CATEGORY_STATUSES.ACTIVE && category.parent_category_id) {
      const parent = await CategoryModel.findById(category.parent_category_id);
      if (parent && parent.status !== CATEGORY_STATUSES.ACTIVE) {
        throw new AppError(
          "Cannot activate a subcategory while its parent category is Inactive.",
          400,
          "INACTIVE_PARENT_CATEGORY"
        );
      }
    }

    const previousStatus = category.status;
    category.status = status;
    await category.save();

    await auditFn(
      {
        req,
        eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
        action: "UPDATE_CATEGORY_STATUS",
        resourceType: "ServiceCategory",
        resourceId: category._id,
        previousState: { status: previousStatus },
        newState: { status: category.status, ...(reason ? { reason } : {}) }
      },
      AuditModel
    );

    return formatCategory(category);
  }

  async function deleteCategory(id, req = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid category identifier.", 400, "INVALID_IDENTIFIER");
    }

    const category = await CategoryModel.findById(id);
    if (!category) {
      throw new AppError("Service category not found.", 404, "CATEGORY_NOT_FOUND");
    }

    const [linkedServices, childCategories, linkedCommissionRules] = await Promise.all([
      ServiceModel.countDocuments({ category_id: category._id }),
      CategoryModel.countDocuments({ parent_category_id: category._id }),
      CommissionRuleModel.countDocuments({ category_id: category._id })
    ]);

    if (linkedServices > 0 || childCategories > 0 || linkedCommissionRules > 0) {
      throw new AppError(
        "Category is referenced by existing services, subcategories, or commission rules. Deactivate it instead to preserve historical integrity.",
        409,
        "CATEGORY_IN_USE"
      );
    }

    const snapshot = { name: category.name, slug: category.slug, status: category.status };
    await CategoryModel.deleteOne({ _id: category._id });

    await auditFn(
      {
        req,
        eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
        action: "DELETE_CATEGORY",
        resourceType: "ServiceCategory",
        resourceId: category._id,
        previousState: snapshot,
        newState: null
      },
      AuditModel
    );

    return { id: String(category._id), deleted: true };
  }

  return {
    listCategories,
    getCategoryById,
    createCategory,
    updateCategory,
    updateCategoryStatus,
    deleteCategory
  };
}

const categoryService = createCategoryService();

module.exports = {
  createCategoryService,
  categoryService,
  toSlug,
  buildCategoryTree
};
