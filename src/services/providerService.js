const mongoose = require("mongoose");
const User = require("../models/User");
const Provider = require("../models/Provider");
const {
  USER_ROLES,
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../constants/enums");
const { AppError } = require("../utils/authUtils");

const NOT_SUBMITTED = "Not Submitted"; // derived label, not stored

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

// Dev4's categories are not ready yet. Set to true when the category list is available.
const REQUIRE_SERVICE_CATEGORY = false;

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
function toOwnView(p, user) {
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
    profile_completed: isProfileComplete(p),
    account_status: p.account_status,
    verification_status: verificationLabel(p),
    verification_rejection_reason: p.verification_rejection_reason || null,
    rating_average: p.rating_average,
    rating_count: p.rating_count
  };
}

// Customers see only approved information (no phone, email, registration number, documents, status details)
function toPublicView(p, user) {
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
    verified: p.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED,
    rating_average: p.rating_average,
    rating_count: p.rating_count
  };
}

function createProviderService({ UserModel = User, ProviderModel = Provider } = {}) {
  // authService creates the Provider at registration; this is a safety net for older accounts
  async function ensureProvider(userId) {
    let provider = await ProviderModel.findOne({ user_id: userId });
    if (!provider) provider = await ProviderModel.create({ user_id: userId, provider_type: PROVIDER_TYPES.INDIVIDUAL });
    return provider;
  }

  async function loadUser(userId) {
    const user = await UserModel.findById(userId);
    if (!user) throw new AppError("User not found", 404, "USER_NOT_FOUND");
    return user;
  }

  async function getMyProfile(userId) {
    const user = await loadUser(userId);
    const provider = await ensureProvider(userId);
    return toOwnView(provider, user);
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
    if (data.service_category_ids !== undefined) provider.service_category_ids = data.service_category_ids;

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
    return toOwnView(provider, user);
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
    return toPublicView(provider, user);
  }

  // For other modules (Dev4, 5, 6, 7, 8)
  async function isProviderEligible(providerId) {
    return isEligible(await getProviderById(providerId));
  }

  return { getMyProfile, updateMyProfile, updateProfileImage, getPublicProfile, getProviderById, isProviderEligible };
}

const providerService = createProviderService();
module.exports = { createProviderService, providerService, toOwnView, toPublicView, isProfileComplete, isEligible,verificationLabel };