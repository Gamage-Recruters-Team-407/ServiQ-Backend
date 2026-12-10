const mongoose = require("mongoose");
const User = require("../models/User");
const Provider = require("../models/Provider");
const Service = require("../models/Service");
const ProviderSchedule = require("../models/ProviderSchedule");
const ServiceCategory = require("../models/ServiceCategory");
const {
  USER_ROLES,
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  SERVICE_STATUSES,
  PRICING_TYPES,
  CATEGORY_STATUSES
} = require("../constants/enums");
const { AppError } = require("../utils/authUtils");

const MAX_COMPARE = 3;

const NOT_SUBMITTED = "Not Submitted"; // derived label, not stored
const ACTIVE_CATEGORY = (CATEGORY_STATUSES && CATEGORY_STATUSES.ACTIVE) || "Active";

function validationError(errors) {
  const err = new AppError(errors[0].message, 400, "VALIDATION_ERROR");
  err.errors = errors; // [{ field, message }] (make sure errorMiddleware returns it)
  return err;
}

function verificationLabel(p) {
  const noDocs = !(p.verification_documents || []).length;
  return p.verification_status === PROVIDER_VERIFICATION_STATUSES.PENDING && noDocs
    ? NOT_SUBMITTED
    : p.verification_status;
}

// Providers must pick at least one Active service category (Dev4's servicecategories collection).
const REQUIRE_SERVICE_CATEGORY = true;

function isProfileComplete(p) {
  const bi = p.business_information || {};
  const exp = p.experience || {};
  const ca = p.coverage_area || {};
  const businessOk =
    p.provider_type !== PROVIDER_TYPES.BUSINESS || Boolean(bi.business_name && bi.registration_number);
  const categoryOk = !REQUIRE_SERVICE_CATEGORY || (p.service_category_ids || []).length > 0;
  return Boolean(
    businessOk && categoryOk && exp.bio && (ca.cities || []).length && (ca.regions || []).length &&
      (ca.areas || []).length
  );
}

const isEligible = (p) =>
  Boolean(p) &&
  p.account_status === PROVIDER_ACCOUNT_STATUSES.ACTIVE &&
  p.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED;

// Provider sees everything about their own profile
function toOwnView(p, user, categories = []) {
  const bi = p.business_information || {};
  const exp = p.experience || {};
  const ca = p.coverage_area || {};
  return {
    id: String(p._id),
    user_id: String(p.user_id),
    first_name: user?.first_name,
    last_name: user?.last_name,
    email: user?.email,
    phone_number: user?.phone_number || null,
    profile_image: user?.profile_image || null,
    provider_type: p.provider_type,
    business_name: bi.business_name || null,
    registration_number: bi.registration_number || null,
    years_of_experience: exp.years_of_experience ?? 0,
    bio: exp.bio || null,
    city: (ca.cities || [])[0] || null,
    district: (ca.regions || [])[0] || null,
    area: (ca.areas || [])[0] || null,
    service_category_ids: (p.service_category_ids || []).map(String),
    service_categories: categories.map((c) => ({ id: String(c._id), name: c.name })),
    profile_completed: isProfileComplete(p),
    account_status: p.account_status,
    verification_status: verificationLabel(p),
    verification_rejection_reason: p.verification_rejection_reason || null,
    rating_average: p.rating_average,
    rating_count: p.rating_count
  };
}

// Customers see only approved information (no phone, email, registration number, documents, status details)
function toPublicView(p, user, categories = []) {
  const bi = p.business_information || {};
  const exp = p.experience || {};
  const ca = p.coverage_area || {};
  const isBusiness = p.provider_type === PROVIDER_TYPES.BUSINESS;
  return {
    id: String(p._id),
    name: isBusiness && bi.business_name ? bi.business_name : `${user?.first_name || ""} ${user?.last_name || ""}`.trim(),
    provider_type: p.provider_type,
    profile_image: user?.profile_image || null,
    years_of_experience: exp.years_of_experience ?? 0,
    bio: exp.bio || null,
    city: (ca.cities || [])[0] || null,
    district: (ca.regions || [])[0] || null,
    areas: ca.areas || [],
    service_category_ids: (p.service_category_ids || []).map(String),
    service_categories: categories.map((c) => ({ id: String(c._id), name: c.name })),
    verified: p.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED,
    rating_average: p.rating_average,
    rating_count: p.rating_count
  };
}

function createProviderService({ UserModel = User, ProviderModel = Provider, ServiceCategoryModel = ServiceCategory } = {}) {
  // authService creates the Provider at registration; this is a safety net for older accounts
  async function ensureProvider(userId) {
    let provider = await ProviderModel.findOne({ user_id: userId });
    if (!provider) provider = await ProviderModel.create({ user_id: userId, provider_type: PROVIDER_TYPES.INDIVIDUAL });
    return provider;
  }

  // Category names for the ids stored on a provider
  async function categoriesFor(provider) {
    const ids = provider.service_category_ids || [];
    if (!ids.length) return [];
    return ServiceCategoryModel.find({ _id: { $in: ids } }).select("name").lean();
  }

  // Active categories a provider can choose from
  async function listServiceCategories() {
    const list = await ServiceCategoryModel.find({ status: ACTIVE_CATEGORY }).sort({ name: 1 }).select("name slug parent_category_id").lean();
    return list.map((c) => ({ id: String(c._id), name: c.name, slug: c.slug || null, parent_category_id: c.parent_category_id ? String(c.parent_category_id) : null }));
  }

  async function loadUser(userId) {
    const user = await UserModel.findById(userId);
    if (!user) throw new AppError("User not found", 404, "USER_NOT_FOUND");
    return user;
  }

  async function getMyProfile(userId) {
    const user = await loadUser(userId);
    const provider = await ensureProvider(userId);
    return toOwnView(provider, user, await categoriesFor(provider));
  }

  async function updateMyProfile(userId, data) {
    const user = await loadUser(userId);
    const provider = await ensureProvider(userId);
    const clean = (v) => (typeof v === "string" && v.trim() === "" ? undefined : v);

    if (data.provider_type !== undefined) provider.provider_type = data.provider_type;
    if (data.business_name !== undefined) provider.business_information.business_name = clean(data.business_name);
    if (data.registration_number !== undefined) provider.business_information.registration_number = clean(data.registration_number);
    if (data.years_of_experience !== undefined) provider.experience.years_of_experience = data.years_of_experience;
    if (data.bio !== undefined) provider.experience.bio = data.bio;
    if (data.city !== undefined) provider.coverage_area.cities = [data.city];
    if (data.district !== undefined) provider.coverage_area.regions = [data.district];
    if (data.area !== undefined) provider.coverage_area.areas = [data.area];
    if (data.service_category_ids !== undefined) {
      const ids = [...new Set(data.service_category_ids.map(String))];
      if (ids.length) {
        const found = await ServiceCategoryModel.countDocuments({ _id: { $in: ids }, status: ACTIVE_CATEGORY });
        if (found !== ids.length)
          throw validationError([{ field: "service_category_ids", message: "One or more selected categories are not available." }]);
      }
      provider.service_category_ids = ids;
    }

    if (provider.provider_type === PROVIDER_TYPES.BUSINESS) {
      const bi = provider.business_information;
      const errors = [];
      if (!bi.business_name) errors.push({ field: "business_name", message: "Business name is required for business accounts." });
      if (!bi.registration_number) errors.push({ field: "registration_number", message: "Business registration number is required for business accounts." });
      if (errors.length) throw validationError(errors);
    }

    const regNo = provider.business_information.registration_number;
    if (regNo) {
      const taken = await ProviderModel.findOne({
        "business_information.registration_number": regNo,
        user_id: { $ne: userId }
      });
      if (taken) throw new AppError("This registration number is already used.", 409, "DUPLICATE_REGISTRATION_NUMBER");
    }

    provider.profile_completed = isProfileComplete(provider);
    await provider.save(); // status fields are never touched here
    return toOwnView(provider, user, await categoriesFor(provider));
  }

  async function updateProfileImage(userId, imageUrl) {
    const user = await loadUser(userId);
    user.profile_image = imageUrl;
    await user.save();
    return { profile_image: user.profile_image };
  }

  async function getProviderById(providerId) {
    if (!mongoose.isValidObjectId(providerId)) return null;
    return ProviderModel.findById(providerId);
  }

  // Customers only see Active + Verified providers. Admin sees any. Provider sees own record.
  async function getPublicProfile(providerId, requester) {
    const provider = await getProviderById(providerId);
    const isOwner = provider && requester && String(provider.user_id) === String(requester._id);
    const isAdmin = requester?.user_role === USER_ROLES.ADMIN;
    if (!provider || (!isEligible(provider) && !isAdmin && !isOwner)) {
      throw new AppError("Provider not found", 404, "PROVIDER_NOT_FOUND");
    }
    const user = await UserModel.findById(provider.user_id);
    return toPublicView(provider, user, await categoriesFor(provider));
  }

  // For other modules (Dev4, 5, 6, 7, 8)
  async function isProviderEligible(providerId) {
    return isEligible(await getProviderById(providerId));
  }

  function pricingUnit(pricingType) {
    if (pricingType === PRICING_TYPES.HOURLY) return "hour";
    if (pricingType === PRICING_TYPES.QUOTE) return "quote";
    return "service";
  }

  function todayString() {
    return new Date().toISOString().slice(0, 10);
  }

  // Dev6: side-by-side compare payload shaped for the frontend compare page
  async function compareProviders(rawIds = []) {
    const ids = [...new Set(rawIds.map((id) => String(id || "").trim()).filter(Boolean))];

    if (!ids.length) {
      throw new AppError("Provide at least one provider id in ?ids=", 400, "VALIDATION_ERROR");
    }
    if (ids.length > MAX_COMPARE) {
      throw new AppError(`You can compare up to ${MAX_COMPARE} providers.`, 400, "VALIDATION_ERROR");
    }

    const invalid = ids.filter((id) => !mongoose.isValidObjectId(id));
    if (invalid.length) {
      throw new AppError("One or more provider ids are invalid.", 400, "INVALID_IDENTIFIER");
    }

    const providers = await ProviderModel.find({
      _id: { $in: ids },
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
    });

    const byId = new Map(providers.map((p) => [String(p._id), p]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    if (!ordered.length) {
      throw new AppError("No eligible providers found for comparison.", 404, "PROVIDER_NOT_FOUND");
    }

    const userIds = ordered.map((p) => p.user_id);
    const providerIds = ordered.map((p) => p._id);

    const today = todayString();
    const [users, services, blockedToday] = await Promise.all([
      UserModel.find({ _id: { $in: userIds } }).lean(),
      Service.find({
        provider_id: { $in: providerIds },
        status: SERVICE_STATUSES.ACTIVE
      })
        .sort({ "price.amount": 1 })
        .lean(),
      // ProviderSchedule stores blocked periods; full-day block today => unavailable
      ProviderSchedule.find({
        provider: { $in: userIds },
        date: today,
        fullDay: true
      })
        .select("provider")
        .lean()
    ]);

    const userById = new Map(users.map((u) => [String(u._id), u]));
    const blockedUserIds = new Set(blockedToday.map((s) => String(s.provider)));

    const cheapestServiceByProvider = new Map();
    for (const service of services) {
      const key = String(service.provider_id);
      if (!cheapestServiceByProvider.has(key)) {
        cheapestServiceByProvider.set(key, service);
      }
    }

    const compared = ordered.map((provider) => {
      const user = userById.get(String(provider.user_id));
      const bi = provider.business_information || {};
      const exp = provider.experience || {};
      const ca = provider.coverage_area || {};
      const isBusiness = provider.provider_type === PROVIDER_TYPES.BUSINESS;
      const service = cheapestServiceByProvider.get(String(provider._id));

      return {
        id: String(provider._id),
        name:
          isBusiness && bi.business_name
            ? bi.business_name
            : `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || "Provider",
        service: service?.name || null,
        city: (ca.cities || [])[0] || null,
        years: exp.years_of_experience ?? 0,
        rating: provider.rating_average ?? 0,
        reviews: provider.rating_count ?? 0,
        price: service?.price?.amount ?? null,
        unit: service ? pricingUnit(service.price?.pricing_type) : null,
        verified: provider.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED,
        available: !blockedUserIds.has(String(provider.user_id)),
        skills: (exp.skills || []).join(", ") || null
      };
    });

    return { providers: compared };
  }

  return {
    getMyProfile,
    updateMyProfile,
    updateProfileImage,
    getPublicProfile,
    getProviderById,
    isProviderEligible,
    listServiceCategories,
    compareProviders
  };
}

const providerService = createProviderService();
module.exports = { createProviderService, providerService, toOwnView, toPublicView, isProfileComplete, isEligible, verificationLabel };