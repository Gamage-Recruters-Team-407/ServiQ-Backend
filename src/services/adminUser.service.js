const User = require("../models/User");
const Customer = require("../models/Customer");
const Booking = require("../models/Booking");
const Provider = require("../models/Provider");
const ServiceCategory = require("../models/ServiceCategory");
const AuditLog = require("../models/AuditLog");
const bookingService = require("./bookingService");
const {
  USER_ROLES,
  USER_STATUSES,
  CUSTOMER_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  AUDIT_EVENT_TYPES,
  AUDIT_OUTCOMES,
  NOTIFICATION_EVENT_TYPES
} = require("../constants/enums");
const AppError = require("../utils/AppError");
const { recordAuditLog } = require("../utils/auditLogger");
const { getDefaultService, notifySafely } = require("./notification.service");

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getDefaultDeps(deps = {}) {
  return {
    User: deps.User || User,
    Customer: deps.Customer || Customer,
    Booking: deps.Booking || Booking,
    Provider: deps.Provider || Provider,
    AuditLog: deps.AuditLog || AuditLog,
    auditLogger: deps.auditLogger || recordAuditLog,
    notificationService: deps.notificationService || getDefaultService()
  };
}

/**
 * Lists users with search, role/status filtering, sorting, and pagination.
 */
async function listUsers(query, deps) {
  const { User: UserModel, Customer: CustomerModel, Booking: BookingModel } = getDefaultDeps(deps);
  const {
    search,
    role,
    status,
    page = 1,
    limit = 20,
    sortBy = "created_at",
    sortOrder = "desc"
  } = query;

  const filter = {};
  if (role) filter.user_role = role;
  if (status) filter.account_status = status;

  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [
      { first_name: regex },
      { last_name: regex },
      { email: regex }
    ];
  }

  const skip = (page - 1) * limit;
  const sortDirection = sortOrder === "asc" ? 1 : -1;
  const sort = { [sortBy]: sortDirection, _id: sortDirection };

  const [users, total] = await Promise.all([
    UserModel.find(filter).select("-password").sort(sort).skip(skip).limit(limit),
    UserModel.countDocuments(filter)
  ]);

  let results = users;
  if (role === USER_ROLES.CUSTOMER && users.length) {
    const profiles = await CustomerModel.find({ user_id: { $in: users.map((user) => user._id) } })
      .select("user_id").lean();
    const profilesByUser = new Map(profiles.map((profile) => [String(profile.user_id), String(profile._id)]));
    const counts = profiles.length ? await BookingModel.aggregate([
      { $match: { customer_id: { $in: profiles.map((profile) => profile._id) } } },
      { $group: { _id: "$customer_id", count: { $sum: 1 } } }
    ]) : [];
    const countsByCustomer = new Map(counts.map(({ _id, count }) => [String(_id), count]));
    results = users.map((user) => {
      const customerId = profilesByUser.get(String(user._id));
      return { ...user.toJSON(), bookings_count: customerId ? countsByCustomer.get(customerId) ?? 0 : null };
    });
  }

  return {
    users: results,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
}

/**
 * Retrieves a user account along with their linked Customer or Provider profile.
 */
async function getUserDetails(userId, deps) {
  const { User: UserModel, Customer: CustomerModel, Provider: ProviderModel, Booking: BookingModel } =
    getDefaultDeps(deps);

  const user = await UserModel.findById(userId).select("-password");
  if (!user) {
    throw new AppError("User not found", 404);
  }

  let profile = null;
  if (user.user_role === USER_ROLES.CUSTOMER) {
    profile = await CustomerModel.findOne({ user_id: user._id });
    const bookings_count = profile ? await BookingModel.countDocuments({ customer_id: profile._id }) : null;
    return { user, profile, bookings_count };
  } else if (user.user_role === USER_ROLES.PROVIDER) {
    profile = await ProviderModel.findOne({ user_id: user._id });
  }

  return { user, profile };
}

/**
 * Updates a user's account_status, synchronizes linked Customer/Provider status,
 * and records an immutable AuditLog entry.
 */
async function updateUserStatus({ userId, status, reason, req }, deps) {
  const {
    User: UserModel,
    Customer: CustomerModel,
    Provider: ProviderModel,
    AuditLog: AuditModel,
    auditLogger,
    notificationService
  } = getDefaultDeps(deps);

  const actorId = req?.user?.id ?? req?.user?._id ?? null;
  if (actorId && String(actorId) === String(userId) && status !== USER_STATUSES.ACTIVE) {
    throw new AppError("Administrators cannot suspend or restrict their own account", 400);
  }

  const transact = deps?.transaction || ((operation) => UserModel.db.transaction(operation));
  let statusChanged = false;
  const updatedUser = await transact(async (session) => {
    const user = await UserModel.findById(userId, "-password", { session });
    if (!user) {
      throw new AppError("User not found", 404);
    }

    if (user.user_role === USER_ROLES.PROVIDER && status === USER_STATUSES.ACTIVE) {
      const profile = await ProviderModel.findOne({ user_id: user._id }, "verification_status", { session });
      if (profile?.verification_status !== PROVIDER_VERIFICATION_STATUSES.VERIFIED) {
        throw new AppError("A provider must be verified before activation.", 409);
      }
    }

    const previousStatus = user.account_status;
    if (previousStatus !== status) {
      statusChanged = true;
      user.account_status = status;
      await user.save({ session });
    }

    let linkedProfile;
    const profileFilter = { user_id: user._id, account_status: { $ne: status } };
    if (user.user_role === USER_ROLES.CUSTOMER && Object.values(CUSTOMER_STATUSES).includes(status)) {
      linkedProfile = await CustomerModel.findOneAndUpdate(profileFilter, { account_status: status }, { session });
    } else if (user.user_role === USER_ROLES.PROVIDER && Object.values(PROVIDER_ACCOUNT_STATUSES).includes(status)) {
      linkedProfile = await ProviderModel.findOneAndUpdate(profileFilter, { account_status: status }, { session });
    }
    if (linkedProfile) statusChanged = true;

    if (previousStatus === status && !linkedProfile) return user;

    const profileChange = linkedProfile
      ? { previous: { profile_account_status: linkedProfile.account_status }, current: { profile_account_status: status } }
      : { previous: {}, current: {} };
    await auditLogger(
      {
        req,
        session,
        eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
        action: "UPDATE_USER_STATUS",
        resourceType: "User",
        resourceId: user._id,
        previousState: { account_status: previousStatus, ...profileChange.previous },
        newState: { account_status: status, reason, ...profileChange.current },
        outcome: AUDIT_OUTCOMES.SUCCESS
      },
      AuditModel
    );

    return user;
  });

  if (statusChanged) {
    await notifySafely({
      recipientId: updatedUser._id,
      eventType: NOTIFICATION_EVENT_TYPES.OTHER,
      relatedRecordId: String(updatedUser._id),
      title: "Account status updated",
      message: `Your account status was updated to ${status}.`
    }, "account", notificationService);
  }
  return updatedUser;
}

/**
 * Reviews a service provider's verification status, optionally updates account_status,
 * synchronizes the linked User account_status when appropriate, and logs an AuditLog entry.
 */
async function reviewProviderVerification(
  { providerId, verification_status, account_status, reason, req },
  deps
) {
  const {
    User: UserModel,
    Provider: ProviderModel,
    AuditLog: AuditModel,
    auditLogger,
    notificationService
  } = getDefaultDeps(deps);

  let provider = await ProviderModel.findById(providerId);
  if (!provider && typeof ProviderModel.findOne === "function") {
    provider = await ProviderModel.findOne({ user_id: providerId });
  }
  if (!provider) {
    throw new AppError("Provider not found", 404);
  }

  const previousState = {
    verification_status: provider.verification_status,
    account_status: provider.account_status
  };

  provider.verification_status = verification_status;

  if (account_status) {
    provider.account_status = account_status;
  } else if (
    verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED &&
    provider.account_status === PROVIDER_ACCOUNT_STATUSES.PENDING
  ) {
    provider.account_status = PROVIDER_ACCOUNT_STATUSES.ACTIVE;
  } else if (
    verification_status === PROVIDER_VERIFICATION_STATUSES.REJECTED &&
    provider.account_status === PROVIDER_ACCOUNT_STATUSES.PENDING
  ) {
    provider.account_status = PROVIDER_ACCOUNT_STATUSES.RESTRICTED;
  }

  const actorId = req?.user?.id ?? req?.user?._id ?? null;
  if (
    verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED &&
    Array.isArray(provider.verification_documents)
  ) {
    const now = new Date();
    provider.verification_documents.forEach((doc) => {
      if (!doc.verified_at) {
        doc.verified_at = now;
        doc.verified_by = actorId;
      }
    });
  }

  await provider.save();

  if (Object.values(USER_STATUSES).includes(provider.account_status)) {
    await UserModel.findByIdAndUpdate(provider.user_id, {
      account_status: provider.account_status
    });
  }

  await auditLogger(
    {
      req,
      eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
      action: "REVIEW_PROVIDER_VERIFICATION",
      resourceType: "Provider",
      resourceId: provider._id,
      previousState,
      newState: {
        verification_status: provider.verification_status,
        account_status: provider.account_status,
        reason
      },
      outcome: AUDIT_OUTCOMES.SUCCESS
    },
    AuditModel
  );

  if (
    previousState.verification_status !== provider.verification_status ||
    previousState.account_status !== provider.account_status
  ) {
    await notifySafely({
      recipientId: provider.user_id,
      eventType: NOTIFICATION_EVENT_TYPES.OTHER,
      relatedRecordId: String(provider._id),
      title: "Provider verification updated",
      message: `Your provider verification status is now ${provider.verification_status}.`
    }, "account", notificationService);
  }

  return provider;
}

async function getProviderCategoryNames({ ProviderModel = Provider } = {}) {
  const providers = await ProviderModel.find({ "service_category_ids.0": { $exists: true } })
    .select("service_category_ids")
    .populate({ path: "service_category_ids", model: ServiceCategory, select: "name" })
    .lean();

  return Object.fromEntries(providers.map((provider) => [
    String(provider._id),
    [...new Set(provider.service_category_ids.map((category) => category?.name).filter(Boolean))]
  ]));
}

async function getProviderBookingCounts(actor, { listBookings = bookingService.listBookings } = {}) {
  const counts = new Map();
  let totalPages = 1;

  for (let page = 1; page <= totalPages; page += 1) {
    const result = await listBookings(actor, { page, limit: 50 });
    for (const booking of result.items) {
      if (!booking.provider_id) continue;
      const providerId = String(booking.provider_id);
      counts.set(providerId, (counts.get(providerId) ?? 0) + 1);
    }
    totalPages = result.pagination.total_pages;
  }

  return Object.fromEntries(counts);
}

module.exports = {
  listUsers,
  getProviderBookingCounts,
  getProviderCategoryNames,
  getUserDetails,
  updateUserStatus,
  reviewProviderVerification
};
