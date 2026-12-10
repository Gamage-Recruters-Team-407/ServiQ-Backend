const User = require("../models/User");
const Customer = require("../models/Customer");
const Provider = require("../models/Provider");
const AuditLog = require("../models/AuditLog");
const {
  USER_ROLES,
  USER_STATUSES,
  CUSTOMER_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  AUDIT_EVENT_TYPES,
  AUDIT_OUTCOMES
} = require("../constants/enums");
const AppError = require("../utils/AppError");
const { recordAuditLog } = require("../utils/auditLogger");

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getDefaultDeps(deps = {}) {
  return {
    User: deps.User || User,
    Customer: deps.Customer || Customer,
    Provider: deps.Provider || Provider,
    AuditLog: deps.AuditLog || AuditLog,
    auditLogger: deps.auditLogger || recordAuditLog
  };
}

/**
 * Lists users with search, role/status filtering, sorting, and pagination.
 */
async function listUsers(query, deps) {
  const { User: UserModel } = getDefaultDeps(deps);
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
  const sort = { [sortBy]: sortOrder === "asc" ? 1 : -1 };

  const [users, total] = await Promise.all([
    UserModel.find(filter).select("-password").sort(sort).skip(skip).limit(limit),
    UserModel.countDocuments(filter)
  ]);

  return {
    users,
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
  const { User: UserModel, Customer: CustomerModel, Provider: ProviderModel } =
    getDefaultDeps(deps);

  const user = await UserModel.findById(userId).select("-password");
  if (!user) {
    throw new AppError("User not found", 404);
  }

  let profile = null;
  if (user.user_role === USER_ROLES.CUSTOMER) {
    profile = await CustomerModel.findOne({ user_id: user._id });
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
    auditLogger
  } = getDefaultDeps(deps);

  const actorId = req?.user?.id ?? req?.user?._id ?? null;
  if (actorId && String(actorId) === String(userId) && status !== USER_STATUSES.ACTIVE) {
    throw new AppError("Administrators cannot suspend or restrict their own account", 400);
  }

  const user = await UserModel.findById(userId).select("-password");
  if (!user) {
    throw new AppError("User not found", 404);
  }

  const previousStatus = user.account_status;
  user.account_status = status;
  await user.save();

  // Keep linked Customer or Provider account_status synchronized (SRS §23.7)
  if (
    user.user_role === USER_ROLES.CUSTOMER &&
    Object.values(CUSTOMER_STATUSES).includes(status)
  ) {
    await CustomerModel.findOneAndUpdate(
      { user_id: user._id },
      { account_status: status }
    );
  } else if (
    user.user_role === USER_ROLES.PROVIDER &&
    Object.values(PROVIDER_ACCOUNT_STATUSES).includes(status)
  ) {
    await ProviderModel.findOneAndUpdate(
      { user_id: user._id },
      { account_status: status }
    );
  }

  await auditLogger(
    {
      req,
      eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
      action: "UPDATE_USER_STATUS",
      resourceType: "User",
      resourceId: user._id,
      previousState: { account_status: previousStatus },
      newState: { account_status: status, reason },
      outcome: AUDIT_OUTCOMES.SUCCESS
    },
    AuditModel
  );

  return user;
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
    auditLogger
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

  return provider;
}

module.exports = {
  listUsers,
  getUserDetails,
  updateUserStatus,
  reviewProviderVerification
};
