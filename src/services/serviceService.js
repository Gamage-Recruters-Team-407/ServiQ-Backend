const mongoose = require("mongoose");
const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const Provider = require("../models/Provider");
const Booking = require("../models/Booking");
const AuditLog = require("../models/AuditLog");
const AppError = require("../utils/AppError");
const { recordAuditLog } = require("../utils/auditLogger");
const { isEligible } = require("./providerService");
const {
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  PROVIDER_TYPES,
  PROVIDER_ACCOUNT_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  USER_ROLES,
  AUDIT_EVENT_TYPES
} = require("../constants/enums");
const { isValidServiceTransition } = require("../constants/serviceTransitions");

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getRequesterRole(requester) {
  return requester?.user_role || requester?.role || null;
}

function getRequesterId(requester) {
  return requester?._id ? String(requester._id) : requester?.id ? String(requester.id) : null;
}

function toPlain(doc) {
  if (!doc) return null;
  return typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
}

function formatSafeProvider(providerDoc) {
  if (!providerDoc || typeof providerDoc !== "object" || !providerDoc._id) return null;
  const user = providerDoc.user_id && typeof providerDoc.user_id === "object" ? providerDoc.user_id : null;
  const bi = providerDoc.business_information || {};
  const isBusiness = providerDoc.provider_type === "Business";
  const displayName =
    isBusiness && bi.business_name
      ? bi.business_name
      : user
        ? `${user.first_name || ""} ${user.last_name || ""}`.trim()
        : bi.business_name || "Service Provider";

  return {
    id: String(providerDoc._id),
    _id: String(providerDoc._id),
    name: displayName || "Service Provider",
    provider_type: providerDoc.provider_type,
    verified: providerDoc.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED,
    account_status: providerDoc.account_status,
    verification_status: providerDoc.verification_status,
    rating_average: providerDoc.rating_average ?? 0,
    rating_count: providerDoc.rating_count ?? 0,
    years_of_experience: providerDoc.experience?.years_of_experience ?? 0,
    cities: providerDoc.coverage_area?.cities || []
  };
}

function formatCategoryRef(categoryDoc) {
  if (!categoryDoc || typeof categoryDoc !== "object" || !categoryDoc._id) return null;
  return {
    id: String(categoryDoc._id),
    _id: String(categoryDoc._id),
    name: categoryDoc.name,
    slug: categoryDoc.slug,
    status: categoryDoc.status
  };
}

function formatService(serviceDoc, { includeAdminFields = false } = {}) {
  const plain = toPlain(serviceDoc);
  if (!plain) return null;

  const category = formatCategoryRef(plain.category_id);
  const provider = formatSafeProvider(plain.provider_id);
  const catalogRef =
    plain.catalog_service_id && typeof plain.catalog_service_id === "object" && plain.catalog_service_id._id
      ? {
          id: String(plain.catalog_service_id._id),
          name: plain.catalog_service_id.name,
          status: plain.catalog_service_id.status
        }
      : null;

  const formatted = {
    ...plain,
    id: String(plain._id),
    category_id: category ? category.id : plain.category_id ? String(plain.category_id) : null,
    category,
    provider_id: provider ? provider.id : plain.provider_id ? String(plain.provider_id) : null,
    provider: provider
      ? includeAdminFields
        ? provider
        : {
            id: provider.id,
            name: provider.name,
            provider_type: provider.provider_type,
            verified: provider.verified,
            rating_average: provider.rating_average,
            rating_count: provider.rating_count,
            years_of_experience: provider.years_of_experience,
            cities: provider.cities
          }
      : null,
    catalog_service_id: catalogRef
      ? catalogRef.id
      : plain.catalog_service_id
        ? String(plain.catalog_service_id)
        : null,
    catalog_service: catalogRef
  };

  return formatted;
}

function createServiceService(deps = {}) {
  const ServiceModel = deps.Service || Service;
  const CategoryModel = deps.ServiceCategory || ServiceCategory;
  const ProviderModel = deps.Provider || Provider;
  const BookingModel = deps.Booking || Booking;
  const AuditModel = deps.AuditLog || AuditLog;
  const auditFn = deps.recordAuditLog || recordAuditLog;

  async function resolveProviderForUser(userId) {
    let provider = await ProviderModel.findOne({ user_id: userId });
    if (!provider && typeof ProviderModel.create === "function") {
      provider = await ProviderModel.create({
        user_id: userId,
        provider_type: PROVIDER_TYPES.INDIVIDUAL
      });
    }
    if (!provider) {
      throw new AppError(
        "Provider profile not found. Complete your provider profile before managing services.",
        404,
        "PROVIDER_NOT_FOUND"
      );
    }
    return provider;
  }

  async function assertCategoryActive(categoryId) {
    if (!mongoose.isValidObjectId(categoryId)) {
      throw new AppError("Invalid service category identifier.", 400, "INVALID_IDENTIFIER");
    }
    const category = await CategoryModel.findById(categoryId);
    if (!category) {
      throw new AppError("Service category not found.", 404, "CATEGORY_NOT_FOUND");
    }
    if (category.status !== CATEGORY_STATUSES.ACTIVE) {
      throw new AppError(
        "Selected service category is Inactive. Choose an active category.",
        400,
        "CATEGORY_INACTIVE"
      );
    }
    return category;
  }

  async function ensureNoDuplicateService({ name, providerId, categoryId, isCatalogTemplate, excludeId = null }) {
    const filter = {
      name: new RegExp(`^${escapeRegex(name.trim())}$`, "i"),
      status: { $ne: SERVICE_STATUSES.ARCHIVED }
    };

    if (isCatalogTemplate || !providerId) {
      filter.is_catalog_template = true;
      filter.category_id = categoryId;
    } else {
      filter.provider_id = providerId;
    }

    if (excludeId) {
      filter._id = { $ne: excludeId };
    }

    const existing = await ServiceModel.findOne(filter);
    if (existing) {
      throw new AppError(
        isCatalogTemplate || !providerId
          ? `A catalogue service named "${existing.name}" already exists in this category.`
          : `You already have an active or draft service offering named "${existing.name}".`,
        409,
        "DUPLICATE_SERVICE"
      );
    }
  }

  async function listServices(query = {}, requester = null) {
    const role = getRequesterRole(requester);
    const isAdmin = role === USER_ROLES.ADMIN;
    const filter = {};

    if (query.catalog_only) {
      filter.is_catalog_template = true;
    } else if (query.provider_only) {
      filter.is_catalog_template = { $ne: true };
      filter.provider_id = { $ne: null };
    } else if (!isAdmin) {
      // Customers browsing marketplace see provider-offered services (not unlinked templates)
      filter.is_catalog_template = { $ne: true };
      filter.provider_id = { $ne: null };
    }

    if (isAdmin) {
      if (query.status) {
        filter.status = query.status;
      }
    } else {
      filter.status = SERVICE_STATUSES.ACTIVE;
    }

    if (query.category_id) {
      filter.category_id = query.category_id;
    }
    if (query.provider_id) {
      filter.provider_id = query.provider_id;
    }
    if (query.pricing_type) {
      filter["price.pricing_type"] = query.pricing_type;
    }
    if (query.min_price !== undefined || query.max_price !== undefined) {
      filter["price.amount"] = {};
      if (query.min_price !== undefined) filter["price.amount"].$gte = Number(query.min_price);
      if (query.max_price !== undefined) filter["price.amount"].$lte = Number(query.max_price);
    }

    const searchTerm = (query.search || query.q || "").trim();
    if (searchTerm) {
      const rx = new RegExp(escapeRegex(searchTerm), "i");
      filter.$or = [{ name: rx }, { description: rx }, { "coverage.coverage_area": rx }];
    }

    if (query.location) {
      const locRx = new RegExp(escapeRegex(query.location.trim()), "i");
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { "coverage.coverage_area": locRx },
          { "coverage.supported_locations": locRx }
        ]
      });
    }

    // For non-admins, ensure linked category is active and linked provider is eligible
    if (!isAdmin) {
      const activeCategories = await CategoryModel.find({
        status: CATEGORY_STATUSES.ACTIVE
      }).select("_id");
      const activeCatIds = activeCategories.map((c) => c._id);

      if (query.category_id) {
        const requestedActive = activeCatIds.some((id) => String(id) === String(query.category_id));
        if (!requestedActive) {
          return {
            services: [],
            pagination: { page: 1, limit: Number(query.limit) || 20, total: 0, total_pages: 1 }
          };
        }
      } else {
        filter.category_id = { $in: activeCatIds };
      }

      if (!query.catalog_only) {
        const eligibleProviders = await ProviderModel.find({
          account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
          verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
        }).select("_id");
        const eligibleProviderIds = eligibleProviders.map((p) => p._id);

        if (query.provider_id) {
          const requestedEligible = eligibleProviderIds.some(
            (id) => String(id) === String(query.provider_id)
          );
          if (!requestedEligible) {
            return {
              services: [],
              pagination: { page: 1, limit: Number(query.limit) || 20, total: 0, total_pages: 1 }
            };
          }
        } else {
          filter.provider_id = { $in: eligibleProviderIds };
        }
      }
    }

    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    const skip = (page - 1) * limit;
    const sortBy = query.sortBy || "created_at";
    const sortDir = query.sortOrder === "asc" ? 1 : -1;

    const [rows, total] = await Promise.all([
      ServiceModel.find(filter)
        .populate("category_id", "name slug status")
        .populate({
          path: "provider_id",
          select: "user_id provider_type business_information experience coverage_area verification_status account_status rating_average rating_count",
          populate: { path: "user_id", select: "first_name last_name profile_image" }
        })
        .populate("catalog_service_id", "name status")
        .sort({ [sortBy]: sortDir })
        .skip(skip)
        .limit(limit),
      ServiceModel.countDocuments(filter)
    ]);

    return {
      services: rows.map((row) => formatService(row, { includeAdminFields: isAdmin })),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1
      }
    };
  }

  async function listMyServices(userId, query = {}) {
    const provider = await resolveProviderForUser(userId);
    const filter = {
      provider_id: provider._id,
      is_catalog_template: { $ne: true }
    };

    if (query.status) filter.status = query.status;
    if (query.category_id) filter.category_id = query.category_id;

    const searchTerm = (query.search || query.q || "").trim();
    if (searchTerm) {
      const rx = new RegExp(escapeRegex(searchTerm), "i");
      filter.$or = [{ name: rx }, { description: rx }];
    }

    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    const skip = (page - 1) * limit;
    const sortBy = query.sortBy || "created_at";
    const sortDir = query.sortOrder === "asc" ? 1 : -1;

    const [rows, total] = await Promise.all([
      ServiceModel.find(filter)
        .populate("category_id", "name slug status")
        .populate("catalog_service_id", "name status")
        .sort({ [sortBy]: sortDir })
        .skip(skip)
        .limit(limit),
      ServiceModel.countDocuments(filter)
    ]);

    return {
      services: rows.map((row) => formatService(row, { includeAdminFields: true })),
      provider_eligibility: {
        provider_id: String(provider._id),
        is_eligible: isEligible(provider),
        account_status: provider.account_status,
        verification_status: provider.verification_status
      },
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1
      }
    };
  }

  async function listProviderServices(providerId, query = {}, requester = null) {
    if (!mongoose.isValidObjectId(providerId)) {
      throw new AppError("Invalid provider identifier.", 400, "INVALID_IDENTIFIER");
    }

    const provider = await ProviderModel.findById(providerId);
    if (!provider) {
      throw new AppError("Provider not found.", 404, "PROVIDER_NOT_FOUND");
    }

    const role = getRequesterRole(requester);
    const reqUserId = getRequesterId(requester);
    const isAdmin = role === USER_ROLES.ADMIN;
    const isOwner = reqUserId && String(provider.user_id) === reqUserId;

    if (!isAdmin && !isOwner && !isEligible(provider)) {
      return {
        services: [],
        pagination: { page: 1, limit: Number(query.limit) || 20, total: 0, total_pages: 1 }
      };
    }

    const filter = {
      provider_id: provider._id,
      is_catalog_template: { $ne: true }
    };

    if (!isAdmin && !isOwner) {
      filter.status = SERVICE_STATUSES.ACTIVE;
      const activeCats = await CategoryModel.find({ status: CATEGORY_STATUSES.ACTIVE }).select("_id");
      filter.category_id = { $in: activeCats.map((c) => c._id) };
    } else if (query.status) {
      filter.status = query.status;
    }

    if (query.category_id) {
      filter.category_id = query.category_id;
    }

    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    const skip = (page - 1) * limit;

    const [rows, total] = await Promise.all([
      ServiceModel.find(filter)
        .populate("category_id", "name slug status")
        .populate("catalog_service_id", "name status")
        .sort({ created_at: -1 })
        .skip(skip)
        .limit(limit),
      ServiceModel.countDocuments(filter)
    ]);

    return {
      services: rows.map((row) => formatService(row, { includeAdminFields: isAdmin || isOwner })),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit) || 1
      }
    };
  }

  async function getServiceById(id, requester = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid service identifier.", 400, "INVALID_IDENTIFIER");
    }

    const service = await ServiceModel.findById(id)
      .populate("category_id", "name slug status")
      .populate({
        path: "provider_id",
        select: "user_id provider_type business_information experience coverage_area verification_status account_status rating_average rating_count",
        populate: { path: "user_id", select: "first_name last_name profile_image" }
      })
      .populate("catalog_service_id", "name status");

    if (!service) {
      throw new AppError("Service not found.", 404, "SERVICE_NOT_FOUND");
    }

    const role = getRequesterRole(requester);
    const reqUserId = getRequesterId(requester);
    const isAdmin = role === USER_ROLES.ADMIN;
    const providerUserId = service.provider_id?.user_id?._id
      ? String(service.provider_id.user_id._id)
      : service.provider_id?.user_id
        ? String(service.provider_id.user_id)
        : null;
    const isOwner = Boolean(reqUserId && providerUserId && reqUserId === providerUserId);

    if (!isAdmin && !isOwner) {
      const catActive = !service.category_id || service.category_id.status === CATEGORY_STATUSES.ACTIVE;
      const providerOk = service.is_catalog_template
        ? role === USER_ROLES.PROVIDER
        : service.provider_id && isEligible(service.provider_id);

      if (service.status !== SERVICE_STATUSES.ACTIVE || !catActive || !providerOk) {
        throw new AppError("Service not found.", 404, "SERVICE_NOT_FOUND");
      }
    }

    return formatService(service, { includeAdminFields: isAdmin || isOwner });
  }

  /**
   * Cross-module adapter matching Dev 7 (Booking) bookingOwnerAdapters contract:
   * returns { id, provider_id, category_id, name, status, price: { amount, currency }, duration_minutes } | null
   */
  async function getServiceForBooking(id) {
    if (!mongoose.isValidObjectId(id)) return null;
    const service = await ServiceModel.findById(id).populate("category_id", "status");
    if (!service || service.is_catalog_template || !service.provider_id) return null;

    const categoryActive =
      !service.category_id || service.category_id.status === CATEGORY_STATUSES.ACTIVE;
    const effectiveStatus =
      categoryActive ? service.status : SERVICE_STATUSES.INACTIVE;

    return {
      id: String(service._id),
      provider_id: String(service.provider_id),
      category_id: service.category_id?._id
        ? String(service.category_id._id)
        : String(service.category_id),
      name: service.name,
      status: effectiveStatus,
      price: {
        amount: service.price?.amount ?? 0,
        currency: service.price?.currency || "LKR",
        pricing_type: service.price?.pricing_type || "Fixed"
      },
      duration_minutes: service.duration_minutes ?? 60
    };
  }

  async function createService(data, requester, req = null) {
    const role = getRequesterRole(requester);
    const reqUserId = getRequesterId(requester);
    const isAdmin = role === USER_ROLES.ADMIN;
    const isProvider = role === USER_ROLES.PROVIDER;

    if (!isAdmin && !isProvider) {
      throw new AppError("You do not have permission to create services.", 403, "FORBIDDEN");
    }

    await assertCategoryActive(data.category_id);

    let targetProviderId = null;
    let isCatalogTemplate = false;
    let resolvedStatus = data.status || SERVICE_STATUSES.ACTIVE;

    if (isProvider) {
      const provider = await resolveProviderForUser(reqUserId);

      if (
        [
          PROVIDER_ACCOUNT_STATUSES.SUSPENDED,
          PROVIDER_ACCOUNT_STATUSES.RESTRICTED,
          PROVIDER_ACCOUNT_STATUSES.INACTIVE
        ].includes(provider.account_status)
      ) {
        throw new AppError(
          `Your provider account is ${provider.account_status} and cannot create service offerings.`,
          403,
          "PROVIDER_ACCOUNT_RESTRICTED"
        );
      }

      if (resolvedStatus === SERVICE_STATUSES.ACTIVE && !isEligible(provider)) {
        throw new AppError(
          "Only active and verified providers can publish Active services. Save as Inactive until verification is complete.",
          403,
          "PROVIDER_NOT_ELIGIBLE"
        );
      }

      if (resolvedStatus === SERVICE_STATUSES.ARCHIVED) {
        throw new AppError("Cannot create a new service directly in Archived status.", 400, "INVALID_STATUS");
      }

      targetProviderId = provider._id;
      isCatalogTemplate = false;

      if (data.catalog_service_id) {
        const template = await ServiceModel.findById(data.catalog_service_id);
        if (!template || template.status !== SERVICE_STATUSES.ACTIVE) {
          throw new AppError(
            "Selected marketplace catalogue service is unavailable or inactive.",
            400,
            "CATALOG_SERVICE_UNAVAILABLE"
          );
        }
      }
    } else {
      // Administrator
      if (data.provider_id) {
        const provider = await ProviderModel.findById(data.provider_id);
        if (!provider) {
          throw new AppError("Assigned service provider not found.", 404, "PROVIDER_NOT_FOUND");
        }
        if (resolvedStatus === SERVICE_STATUSES.ACTIVE && !isEligible(provider)) {
          throw new AppError(
            "Cannot assign an Active service to an unverified or inactive provider.",
            400,
            "PROVIDER_NOT_ELIGIBLE"
          );
        }
        targetProviderId = provider._id;
        isCatalogTemplate = Boolean(data.is_catalog_template ?? false);
      } else {
        targetProviderId = null;
        isCatalogTemplate = true;
      }
    }

    await ensureNoDuplicateService({
      name: data.name,
      providerId: targetProviderId,
      categoryId: data.category_id,
      isCatalogTemplate
    });

    const created = await ServiceModel.create({
      provider_id: targetProviderId,
      catalog_service_id: data.catalog_service_id ?? null,
      is_catalog_template: isCatalogTemplate,
      category_id: data.category_id,
      name: data.name.trim(),
      description: data.description.trim(),
      price: {
        amount: data.price.amount,
        currency: data.price.currency || "LKR",
        pricing_type: data.price.pricing_type || "Fixed"
      },
      coverage: {
        coverage_area: data.coverage?.coverage_area || "",
        supported_locations: data.coverage?.supported_locations || [],
        radius_km: data.coverage?.radius_km ?? 0
      },
      status: resolvedStatus,
      duration_minutes: data.duration_minutes ?? 60,
      images: data.images || [],
      availability_info: data.availability_info || ""
    });

    if (isAdmin) {
      await auditFn(
        {
          req,
          eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
          action: "CREATE_SERVICE",
          resourceType: "Service",
          resourceId: created._id,
          previousState: null,
          newState: {
            name: created.name,
            category_id: String(created.category_id),
            provider_id: created.provider_id ? String(created.provider_id) : null,
            is_catalog_template: created.is_catalog_template,
            status: created.status
          }
        },
        AuditModel
      );
    }

    return formatService(created, { includeAdminFields: true });
  }

  async function updateService(id, data, requester, req = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid service identifier.", 400, "INVALID_IDENTIFIER");
    }

    const role = getRequesterRole(requester);
    const reqUserId = getRequesterId(requester);
    const isAdmin = role === USER_ROLES.ADMIN;
    const isProvider = role === USER_ROLES.PROVIDER;

    if (!isAdmin && !isProvider) {
      throw new AppError("You do not have permission to update services.", 403, "FORBIDDEN");
    }

    const service = await ServiceModel.findById(id);
    if (!service) {
      throw new AppError("Service not found.", 404, "SERVICE_NOT_FOUND");
    }

    let ownerProvider = null;
    if (isProvider) {
      ownerProvider = await resolveProviderForUser(reqUserId);
      if (!service.provider_id || String(service.provider_id) !== String(ownerProvider._id)) {
        throw new AppError("You can only modify your own service offerings.", 403, "FORBIDDEN");
      }
      if (service.status === SERVICE_STATUSES.ARCHIVED) {
        throw new AppError(
          "Archived services cannot be modified. Contact an administrator to restore it.",
          400,
          "SERVICE_ARCHIVED"
        );
      }
    }

    const previousState = {
      name: service.name,
      category_id: String(service.category_id),
      price: service.price,
      status: service.status
    };

    const nextCategoryId = data.category_id ?? service.category_id;
    if (data.category_id && String(data.category_id) !== String(service.category_id)) {
      await assertCategoryActive(data.category_id);
      service.category_id = data.category_id;
    }

    if (isAdmin && data.provider_id !== undefined) {
      if (data.provider_id === null) {
        service.provider_id = null;
        service.is_catalog_template = true;
      } else {
        const provider = await ProviderModel.findById(data.provider_id);
        if (!provider) {
          throw new AppError("Assigned service provider not found.", 404, "PROVIDER_NOT_FOUND");
        }
        service.provider_id = provider._id;
        service.is_catalog_template = Boolean(data.is_catalog_template ?? false);
      }
    }

    if (data.name !== undefined && data.name.trim() !== service.name) {
      await ensureNoDuplicateService({
        name: data.name,
        providerId: service.provider_id,
        categoryId: nextCategoryId,
        isCatalogTemplate: service.is_catalog_template,
        excludeId: service._id
      });
      service.name = data.name.trim();
    }

    if (data.description !== undefined) service.description = data.description.trim();
    if (data.price !== undefined) {
      service.price = {
        amount: data.price.amount ?? service.price?.amount ?? 0,
        currency: data.price.currency ?? service.price?.currency ?? "LKR",
        pricing_type: data.price.pricing_type ?? service.price?.pricing_type ?? "Fixed"
      };
    }
    if (data.coverage !== undefined) {
      service.coverage = {
        coverage_area: data.coverage.coverage_area ?? service.coverage?.coverage_area ?? "",
        supported_locations:
          data.coverage.supported_locations ?? service.coverage?.supported_locations ?? [],
        radius_km: data.coverage.radius_km ?? service.coverage?.radius_km ?? 0
      };
    }
    if (data.duration_minutes !== undefined) service.duration_minutes = data.duration_minutes;
    if (data.images !== undefined) service.images = data.images;
    if (data.availability_info !== undefined) service.availability_info = data.availability_info;

    if (data.status !== undefined && data.status !== service.status) {
      if (!isValidServiceTransition(service.status, data.status, role)) {
        throw new AppError(
          `Cannot transition service status from ${service.status} to ${data.status}.`,
          400,
          "INVALID_STATUS_TRANSITION"
        );
      }
      if (data.status === SERVICE_STATUSES.ACTIVE) {
        await assertCategoryActive(service.category_id);
        if (service.provider_id) {
          const prov = ownerProvider || (await ProviderModel.findById(service.provider_id));
          if (!isEligible(prov)) {
            throw new AppError(
              "Only active and verified providers can activate a service offering.",
              403,
              "PROVIDER_NOT_ELIGIBLE"
            );
          }
        }
      }
      service.status = data.status;
    }

    await service.save();

    if (isAdmin) {
      await auditFn(
        {
          req,
          eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
          action: "UPDATE_SERVICE",
          resourceType: "Service",
          resourceId: service._id,
          previousState,
          newState: {
            name: service.name,
            category_id: String(service.category_id),
            price: service.price,
            status: service.status
          }
        },
        AuditModel
      );
    }

    return formatService(service, { includeAdminFields: true });
  }

  async function updateServiceStatus(id, { status, reason = "" }, requester, req = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid service identifier.", 400, "INVALID_IDENTIFIER");
    }

    const role = getRequesterRole(requester);
    const reqUserId = getRequesterId(requester);
    const isAdmin = role === USER_ROLES.ADMIN;
    const isProvider = role === USER_ROLES.PROVIDER;

    if (!isAdmin && !isProvider) {
      throw new AppError("You do not have permission to change service status.", 403, "FORBIDDEN");
    }

    const service = await ServiceModel.findById(id);
    if (!service) {
      throw new AppError("Service not found.", 404, "SERVICE_NOT_FOUND");
    }

    let ownerProvider = null;
    if (isProvider) {
      ownerProvider = await resolveProviderForUser(reqUserId);
      if (!service.provider_id || String(service.provider_id) !== String(ownerProvider._id)) {
        throw new AppError("You can only change the status of your own services.", 403, "FORBIDDEN");
      }
    }

    if (!isValidServiceTransition(service.status, status, role)) {
      throw new AppError(
        `Cannot transition service status from ${service.status} to ${status}.`,
        400,
        "INVALID_STATUS_TRANSITION"
      );
    }

    // Re-verify category & provider eligibility whenever activating (FR-SVC-005)
    if (status === SERVICE_STATUSES.ACTIVE) {
      await assertCategoryActive(service.category_id);
      if (service.provider_id) {
        const prov = ownerProvider || (await ProviderModel.findById(service.provider_id));
        if (!isEligible(prov)) {
          throw new AppError(
            "Service cannot be activated while the provider account is not Active and Verified.",
            403,
            "PROVIDER_NOT_ELIGIBLE"
          );
        }
      }
    }

    const previousStatus = service.status;
    service.status = status;
    await service.save();

    if (isAdmin) {
      await auditFn(
        {
          req,
          eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
          action: "UPDATE_SERVICE_STATUS",
          resourceType: "Service",
          resourceId: service._id,
          previousState: { status: previousStatus },
          newState: { status: service.status, ...(reason ? { reason } : {}) }
        },
        AuditModel
      );
    }

    return formatService(service, { includeAdminFields: true });
  }

  async function deleteService(id, requester, req = null) {
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid service identifier.", 400, "INVALID_IDENTIFIER");
    }

    const role = getRequesterRole(requester);
    const reqUserId = getRequesterId(requester);
    const isAdmin = role === USER_ROLES.ADMIN;
    const isProvider = role === USER_ROLES.PROVIDER;

    if (!isAdmin && !isProvider) {
      throw new AppError("You do not have permission to delete services.", 403, "FORBIDDEN");
    }

    const service = await ServiceModel.findById(id);
    if (!service) {
      throw new AppError("Service not found.", 404, "SERVICE_NOT_FOUND");
    }

    if (isProvider) {
      const provider = await resolveProviderForUser(reqUserId);
      if (!service.provider_id || String(service.provider_id) !== String(provider._id)) {
        throw new AppError("You can only remove your own service offerings.", 403, "FORBIDDEN");
      }
    }

    // Preserve historical booking references (SRS §9.9, §23.2 FR-ADM-004, §27.4.2)
    const bookingCount = await BookingModel.countDocuments({ service_id: service._id });
    const dependentOfferings = service.is_catalog_template
      ? await ServiceModel.countDocuments({ catalog_service_id: service._id })
      : 0;

    if (bookingCount > 0 || dependentOfferings > 0) {
      const previousStatus = service.status;
      service.status = SERVICE_STATUSES.ARCHIVED;
      await service.save();

      if (isAdmin) {
        await auditFn(
          {
            req,
            eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
            action: "UPDATE_SERVICE_STATUS",
            resourceType: "Service",
            resourceId: service._id,
            previousState: { status: previousStatus },
            newState: { status: SERVICE_STATUSES.ARCHIVED, reason: "Archived to preserve historical references" }
          },
          AuditModel
        );
      }

      return {
        id: String(service._id),
        archived: true,
        deleted: false,
        status: SERVICE_STATUSES.ARCHIVED,
        message: "Service has historical bookings or linked offerings and was archived instead of permanently deleted."
      };
    }

    const snapshot = { name: service.name, status: service.status };
    await ServiceModel.deleteOne({ _id: service._id });

    if (isAdmin) {
      await auditFn(
        {
          req,
          eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
          action: "DELETE_SERVICE",
          resourceType: "Service",
          resourceId: service._id,
          previousState: snapshot,
          newState: null
        },
        AuditModel
      );
    }

    return {
      id: String(service._id),
      archived: false,
      deleted: true,
      message: "Service removed successfully."
    };
  }

  return {
    listServices,
    listMyServices,
    listProviderServices,
    getServiceById,
    getServiceForBooking,
    createService,
    updateService,
    updateServiceStatus,
    deleteService
  };
}

const serviceService = createServiceService();

module.exports = {
  createServiceService,
  serviceService,
  formatService
};
