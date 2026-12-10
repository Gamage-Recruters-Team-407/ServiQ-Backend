const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const Booking = require("../models/Booking");
const AuditLog = require("../models/AuditLog");
const AppError = require("../utils/AppError");
const { recordAuditLog } = require("../utils/auditLogger");
const {
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  AUDIT_EVENT_TYPES,
  AUDIT_OUTCOMES
} = require("../constants/enums");

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getDefaultDeps(deps = {}) {
  return {
    ServiceModel: deps.ServiceModel || Service,
    CategoryModel: deps.CategoryModel || ServiceCategory,
    BookingModel: deps.BookingModel || Booking,
    AuditModel: deps.AuditModel || AuditLog,
    auditLogger: deps.auditLogger || recordAuditLog
  };
}

function resolveProviderName(provider) {
  if (!provider || typeof provider !== "object") return "Unknown Provider";
  const bizName = provider.business_information?.business_name;
  if (bizName) return bizName;
  const user = provider.user_id;
  if (user && typeof user === "object") {
    const full = `${user.first_name || ""} ${user.last_name || ""}`.trim();
    if (full) return full;
    if (user.email) return user.email;
  }
  return "Provider";
}

async function listServices(query = {}, deps) {
  const { ServiceModel, BookingModel } = getDefaultDeps(deps);
  const {
    search,
    categoryId,
    providerId,
    status,
    page = 1,
    limit = 20,
    sortOrder = "desc"
  } = query;

  const filter = {};
  if (categoryId) filter.category_id = categoryId;
  if (providerId) filter.provider_id = providerId;
  if (status) filter.status = status;

  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: regex }, { description: regex }];
  }

  const skip = (page - 1) * limit;
  const sortDir = sortOrder === "asc" ? 1 : -1;

  const [rawServices, total, activeCount, inactiveCount, unavailableCount, archivedCount] =
    await Promise.all([
      ServiceModel.find(filter)
        .populate("category_id", "name slug status")
        .populate({
          path: "provider_id",
          select: "business_information.business_name provider_type verification_status account_status user_id",
          populate: { path: "user_id", select: "first_name last_name email" }
        })
        .sort({ created_at: sortDir, _id: sortDir })
        .skip(skip)
        .limit(limit)
        .lean(),
      ServiceModel.countDocuments(filter),
      ServiceModel.countDocuments({ status: SERVICE_STATUSES.ACTIVE }),
      ServiceModel.countDocuments({ status: SERVICE_STATUSES.INACTIVE }),
      ServiceModel.countDocuments({ status: SERVICE_STATUSES.TEMPORARILY_UNAVAILABLE }),
      ServiceModel.countDocuments({ status: SERVICE_STATUSES.ARCHIVED })
    ]);

  const serviceIds = rawServices.map((s) => s._id).filter(Boolean);
  let bookingCountsByService = new Map();

  if (serviceIds.length > 0 && typeof BookingModel.aggregate === "function") {
    const agg = await BookingModel.aggregate([
      { $match: { service_id: { $in: serviceIds } } },
      { $group: { _id: "$service_id", count: { $sum: 1 } } }
    ]);
    bookingCountsByService = new Map(agg.map((row) => [String(row._id), row.count]));
  }

  const services = rawServices.map((svc) => ({
    ...svc,
    providerName: resolveProviderName(svc.provider_id),
    categoryName: svc.category_id?.name || "Uncategorized",
    bookingsCount: bookingCountsByService.get(String(svc._id)) || 0
  }));

  return {
    services,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit))
    },
    summary: {
      total: activeCount + inactiveCount + unavailableCount + archivedCount,
      filteredTotal: total,
      activeCount,
      inactiveCount,
      unavailableCount,
      archivedCount
    }
  };
}

async function updateStatus({ Model, id, status, reason, req, action, resourceType, notFound, AuditModel, auditLogger, transaction }) {
  const transact = transaction || ((operation) => Model.db.transaction(operation));
  return transact(async (session) => {
    const record = await Model.findById(id, null, { session });
    if (!record) throw new AppError(notFound, 404);
    if (record.status === status) return record;

    const previousStatus = record.status;
    record.status = status;
    await record.save({ session });
    await auditLogger(
      {
        req,
        session,
        eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
        action,
        resourceType,
        resourceId: record._id,
        previousState: { status: previousStatus },
        newState: { status },
        reason,
        outcome: AUDIT_OUTCOMES.SUCCESS
      },
      AuditModel
    );

    return record;
  });
}

async function updateServiceStatus({ serviceId, status, reason, req }, deps) {
  const { ServiceModel, AuditModel, auditLogger } = getDefaultDeps(deps);
  return updateStatus({
    Model: ServiceModel, id: serviceId, status, reason, req, AuditModel, auditLogger,
    action: "UPDATE_SERVICE_STATUS", resourceType: "Service", notFound: "Service not found",
    transaction: deps?.transaction
  });
}

async function listCategories(query = {}, deps) {
  const { CategoryModel, ServiceModel } = getDefaultDeps(deps);
  const { search, status, page = 1, limit = 50 } = query;

  const filter = {};
  if (status) filter.status = status;
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: regex }, { slug: regex }, { description: regex }];
  }

  const skip = (page - 1) * limit;

  const [rawCategories, total, activeCount, inactiveCount] = await Promise.all([
    CategoryModel.find(filter)
      .populate("parent_category_id", "name slug")
      .sort({ name: 1, _id: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    CategoryModel.countDocuments(filter),
    CategoryModel.countDocuments({ status: CATEGORY_STATUSES.ACTIVE }),
    CategoryModel.countDocuments({ status: CATEGORY_STATUSES.INACTIVE })
  ]);

  const categoryIds = rawCategories.map((c) => c._id).filter(Boolean);
  let serviceCountsByCategory = new Map();

  if (categoryIds.length > 0 && typeof ServiceModel.aggregate === "function") {
    const agg = await ServiceModel.aggregate([
      { $match: { category_id: { $in: categoryIds } } },
      { $group: { _id: "$category_id", count: { $sum: 1 } } }
    ]);
    serviceCountsByCategory = new Map(agg.map((row) => [String(row._id), row.count]));
  }

  const categories = rawCategories.map((cat) => ({
    ...cat,
    parentCategoryName: cat.parent_category_id?.name || null,
    servicesCount: serviceCountsByCategory.get(String(cat._id)) || 0
  }));

  return {
    categories,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit))
    },
    summary: {
      total: activeCount + inactiveCount,
      filteredTotal: total,
      activeCount,
      inactiveCount
    }
  };
}

async function updateCategoryStatus({ categoryId, status, reason, req }, deps) {
  const { CategoryModel, AuditModel, auditLogger } = getDefaultDeps(deps);
  return updateStatus({
    Model: CategoryModel, id: categoryId, status, reason, req, AuditModel, auditLogger,
    action: "UPDATE_CATEGORY_STATUS", resourceType: "ServiceCategory", notFound: "Service category not found",
    transaction: deps?.transaction
  });
}

module.exports = {
  listServices,
  updateServiceStatus,
  listCategories,
  updateCategoryStatus
};
