const fs = require("fs/promises");
const path = require("path");
const mongoose = require("mongoose");
const User = require("../models/User");
const Provider = require("../models/Provider");
const AuditLog = require("../models/AuditLog");
const ServiceCategory = require("../models/ServiceCategory");
const {
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES: V,
  PROVIDER_ACCOUNT_STATUSES: S,
  USER_STATUSES: U,
  AUDIT_EVENT_TYPES,
  AUDIT_OUTCOMES
} = require("../constants/enums");
const { AppError } = require("../utils/authUtils");
const { resolveVerificationPath } = require("../utils/privateStorage");
const { validationError, pushHistory } = require("../utils/providerHelpers");
const { writeAuditLog } = require("../utils/auditLogWriter");
const { toOwnView, verificationLabel } = require("./providerService");
const { labelFor } = require("./providerVerificationService");

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NOT_SUBMITTED = "Not Submitted";

// authenticate() allows only User.account_status = Active, so these also block login.
const USER_STATUS_FOR_PROVIDER_STATUS = {
  [S.ACTIVE]: U.ACTIVE,
  [S.INACTIVE]: U.INACTIVE,
  [S.SUSPENDED]: U.SUSPENDED,
  [S.RESTRICTED]: U.RESTRICTED
};

// Maps the UI verification filter to a Mongo filter ("Not Submitted" is derived: Pending + no documents)
function verificationFilter(value) {
  if (value === NOT_SUBMITTED) return { verification_status: V.PENDING, "verification_documents.0": { $exists: false } };
  if (value === V.PENDING) return { verification_status: V.PENDING, "verification_documents.0": { $exists: true } };
  if (Object.values(V).includes(value)) return { verification_status: value };
  return null;
}

async function defaultRunInTransaction(work) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(() => work(session)); // work() may run again on a transient error
  } finally {
    await session.endSession();
  }
}

const adminName = (admin) => `${admin.first_name || ""} ${admin.last_name || ""}`.trim() || "Admin";
const snapshot = (provider, user) => ({
  account_status: provider.account_status,
  verification_status: provider.verification_status,
  user_account_status: user.account_status
});

// Approval only activates an account that is still Pending. It never overrides a suspension.
function decideActivation(provider, user) {
  if (provider.account_status !== S.PENDING) return { activate: false, reason: "ACCOUNT_NOT_PENDING" };
  if (![U.ACTIVE, U.PENDING_VERIFICATION].includes(user.account_status)) return { activate: false, reason: "USER_ACCOUNT_BLOCKED" };
  return { activate: true, reason: null };
}

function createProviderAdminService({
  UserModel = User,
  ProviderModel = Provider,
  AuditLogModel = AuditLog,
  ServiceCategoryModel = ServiceCategory,
  runInTransaction = defaultRunInTransaction
} = {}) {
  const withSession = (query, session) => (session ? query.session(session) : query);

  async function loadProvider(providerId, session) {
    if (!mongoose.isValidObjectId(providerId)) throw new AppError("Provider not found", 404, "PROVIDER_NOT_FOUND");
    const provider = await withSession(ProviderModel.findById(providerId), session);
    if (!provider) throw new AppError("Provider not found", 404, "PROVIDER_NOT_FOUND");
    return provider;
  }

  async function loadLinkedUser(provider, session) {
    const user = await withSession(UserModel.findById(provider.user_id), session);
    if (!user) throw new AppError("The linked user account was not found.", 409, "USER_NOT_FOUND");
    return user;
  }

  // id -> { id, name } for the given category ids (one query)
  async function categoryNames(ids) {
    const unique = [...new Set(ids.map(String))];
    if (!unique.length) return new Map();
    const rows = await ServiceCategoryModel.find({ _id: { $in: unique } }).select("name").lean();
    return new Map(rows.map((c) => [String(c._id), { id: String(c._id), name: c.name }]));
  }
  const namesFor = (ids, map) => (ids || []).map((id) => map.get(String(id))).filter(Boolean);

  async function toDetailView(provider) {
    const user = await UserModel.findById(provider.user_id);
    const catMap = await categoryNames(provider.service_category_ids || []);
    return {
      ...toOwnView(provider, user, namesFor(provider.service_category_ids, catMap).map((c) => ({ _id: c.id, name: c.name }))),
      user_account_status: user?.account_status || null,
      documents: (provider.verification_documents || []).map((d) => ({
        id: String(d._id),
        document_type: d.document_type,
        label: labelFor(d.document_type),
        uploaded_at: d.uploaded_at,
        review_status: d.review_status || "Pending"
      })),
      status_history: (provider.status_history || [])
        .map((h) => ({ type: h.type, from: h.from, to: h.to, reason: h.reason || null, by_name: h.by_name || null, at: h.at }))
        .reverse() // newest first
    };
  }

  async function listProviders(query = {}) {
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 10));

    const filter = {};
    if (Object.values(PROVIDER_TYPES).includes(query.type)) filter.provider_type = query.type;
    if (Object.values(S).includes(query.status)) filter.account_status = query.status;
    Object.assign(filter, verificationFilter(query.verification) || {});

    // ?category=<ServiceCategory _id>  (server-side, so total / total_pages follow the filter)
    const category = typeof query.category === "string" ? query.category.trim() : "";
    if (category) {
      if (!mongoose.isValidObjectId(category))
        throw validationError([{ field: "category", message: "Invalid category id." }]);
      filter.service_category_ids = new mongoose.Types.ObjectId(category);
    }

    const term = typeof query.search === "string" ? query.search.trim() : "";
    if (term) {
      const rx = new RegExp(escapeRegex(term), "i");
      const users = await UserModel.find({ $or: [{ first_name: rx }, { last_name: rx }, { email: rx }] }).select("_id").lean();
      filter.$or = [
        { user_id: { $in: users.map((u) => u._id) } },
        { "business_information.business_name": rx },
        { "coverage_area.cities": rx }
      ];
    }

    const [total, providers, all, individual, business, pending] = await Promise.all([
      ProviderModel.countDocuments(filter),
      ProviderModel.find(filter).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      ProviderModel.countDocuments({}),
      ProviderModel.countDocuments({ provider_type: PROVIDER_TYPES.INDIVIDUAL }),
      ProviderModel.countDocuments({ provider_type: PROVIDER_TYPES.BUSINESS }),
      ProviderModel.countDocuments(verificationFilter(V.PENDING))
    ]);

    const users = await UserModel.find({ _id: { $in: providers.map((p) => p.user_id) } })
      .select("first_name last_name email profile_image")
      .lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    const catMap = await categoryNames(providers.flatMap((p) => p.service_category_ids || []));

    const items = providers.map((p) => {
      const u = byId.get(String(p.user_id)) || {};
      const fullName = `${u.first_name || ""} ${u.last_name || ""}`.trim();
      return {
        id: String(p._id),
        name: p.provider_type === PROVIDER_TYPES.BUSINESS && p.business_information?.business_name ? p.business_information.business_name : fullName,
        email: u.email || null,
        profile_image: u.profile_image || null,
        city: (p.coverage_area?.cities || [])[0] || null,
        provider_type: p.provider_type,
        service_categories: namesFor(p.service_category_ids, catMap),
        rating_average: p.rating_average,
        verification_status: verificationLabel(p),
        account_status: p.account_status
      };
    });

    return { items, page, limit, total, total_pages: Math.max(1, Math.ceil(total / limit)), counts: { all, individual, business, pending_verification: pending } };
  }

  async function getProviderDetail(providerId) {
    return toDetailView(await loadProvider(providerId));
  }

  async function getDocumentFile(providerId, docId) {
    const provider = await loadProvider(providerId);
    const doc = (provider.verification_documents || []).find((d) => String(d._id) === String(docId));
    const abs = doc && resolveVerificationPath(doc.document_url);
    if (!abs) throw new AppError("Document not found", 404, "DOCUMENT_NOT_FOUND");
    try {
      await fs.access(abs);
    } catch {
      throw new AppError("Document file not found", 404, "DOCUMENT_FILE_MISSING");
    }
    return { absPath: abs, filename: `${doc.document_type}${path.extname(abs)}` };
  }

  // Provider status, linked User status, provider history and the AuditLog row are written in ONE transaction.
  async function reviewVerification(admin, providerId, { action, reason, invalid_document_ids: invalidIds = [] }) {
    let provider;
    let activation = { activated: false, reason: null };

    await runInTransaction(async (session) => {
      provider = await loadProvider(providerId, session);
      const user = await loadLinkedUser(provider, session);

      const reviewable =
        [V.PENDING, V.UNDER_REVIEW].includes(provider.verification_status) && (provider.verification_documents || []).length > 0;
      if (!reviewable) throw new AppError("There is no pending verification to review.", 409, "NOT_REVIEWABLE");
      if (action === "reject" && !(reason && reason.trim()))
        throw validationError([{ field: "reason", message: "Enter a reason for rejecting." }]);
      const docIds = new Set(provider.verification_documents.map((d) => String(d._id)));
      const unknown = (invalidIds || []).filter((id) => !docIds.has(String(id)));
      if (unknown.length)
        throw validationError([{ field: "invalid_document_ids", message: "One or more documents do not belong to this provider." }]);

      const before = snapshot(provider, user);
      const fromLabel = verificationLabel(provider);
      const now = new Date();
      const who = { by: admin._id, byName: adminName(admin) };
      let userStatusUpdate = null;
      activation = { activated: false, reason: null };

      if (action === "approve") {
        provider.verification_status = V.VERIFIED;
        provider.verification_rejection_reason = undefined;
        provider.verification_documents.forEach((d) => { d.verified_at = now; d.verified_by = admin._id; d.review_status = "Valid"; });
      } else {
        provider.verification_status = V.REJECTED;
        provider.verification_rejection_reason = reason.trim();
        // With a list: listed documents are Invalid, the rest are accepted (kept on re-submit).
        // Without a list: every document is Invalid, so the provider uploads all of them again.
        const invalid = new Set((invalidIds || []).map(String));
        const all = invalid.size === 0;
        provider.verification_documents.forEach((d) => {
          const bad = all || invalid.has(String(d._id));
          d.review_status = bad ? "Invalid" : "Valid";
          d.verified_at = bad ? null : now;
          d.verified_by = bad ? null : admin._id;
        });
      }
      provider.verification_reviewed_by = admin._id;
      provider.verification_reviewed_at = now;
      pushHistory(provider, { type: "verification", from: fromLabel, to: provider.verification_status, reason: action === "reject" ? reason.trim() : "Approved", ...who });

      if (action === "approve") {
        const decision = decideActivation(provider, user);
        activation = { activated: decision.activate, reason: decision.reason };
        if (decision.activate) {
          pushHistory(provider, { type: "account", from: provider.account_status, to: S.ACTIVE, reason: "Verification approved", ...who });
          provider.account_status = S.ACTIVE;
          if (user.account_status === U.PENDING_VERIFICATION) userStatusUpdate = U.ACTIVE;
        }
      }

      await provider.save({ session });
      if (userStatusUpdate) await UserModel.updateOne({ _id: user._id }, { $set: { account_status: userStatusUpdate } }, { session });

      await writeAuditLog(
        AuditLogModel,
        {
          actorId: admin._id,
          action: action === "approve" ? "PROVIDER_VERIFICATION_APPROVED" : "PROVIDER_VERIFICATION_REJECTED",
          entityType: "Provider",
          entityId: provider._id,
          eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
          outcome: AUDIT_OUTCOMES.SUCCESS,
          details: {
            admin_id: String(admin._id),
            provider_id: String(provider._id),
            user_id: String(user._id),
            result: action === "approve" ? "Approved" : "Rejected",
            previous: before,
            new: { ...before, verification_status: provider.verification_status, account_status: provider.account_status, user_account_status: userStatusUpdate || user.account_status },
            reason: action === "reject" ? reason.trim() : undefined,
            account_activation: activation
          }
        },
        session
      );
    });

    return { ...(await toDetailView(provider)), activation };
  }

  async function changeStatus(admin, providerId, { status, reason, notes }) {
    let provider;

    await runInTransaction(async (session) => {
      provider = await loadProvider(providerId, session);
      const user = await loadLinkedUser(provider, session);
      const userStatus = USER_STATUS_FOR_PROVIDER_STATUS[status];
      if (!userStatus) throw new AppError("This status cannot be set by an administrator.", 400, "INVALID_STATUS");

      if (provider.account_status === status && user.account_status === userStatus)
        throw new AppError(`Provider is already ${status}.`, 409, "STATUS_UNCHANGED");
      if (status === S.ACTIVE && provider.verification_status !== V.VERIFIED)
        throw new AppError("A provider must be verified before activation.", 409, "NOT_VERIFIED");
      if (status !== S.ACTIVE && !(reason && reason.trim()))
        throw validationError([{ field: "reason", message: "Enter a reason for this status change." }]);

      const before = snapshot(provider, user);
      pushHistory(provider, { type: "account", from: provider.account_status, to: status, reason, by: admin._id, byName: adminName(admin) });
      provider.account_status = status;

      await provider.save({ session });
      if (user.account_status !== userStatus) {
        await UserModel.updateOne({ _id: user._id }, { $set: { account_status: userStatus } }, { session });
      }

      await writeAuditLog(
        AuditLogModel,
        {
          actorId: admin._id,
          action: "PROVIDER_STATUS_CHANGED",
          entityType: "Provider",
          entityId: provider._id,
          eventType: AUDIT_EVENT_TYPES.ADMINISTRATIVE_AUDIT,
          outcome: AUDIT_OUTCOMES.SUCCESS,
          details: {
            admin_id: String(admin._id),
            provider_id: String(provider._id),
            user_id: String(user._id),
            result: "Status changed",
            previous: before,
            new: { ...before, account_status: status, user_account_status: userStatus },
            reason: reason ? reason.trim() : undefined,
            notes: notes ? notes.trim() : undefined
          }
        },
        session
      );
    });

    return toDetailView(provider);
  }

  return { listProviders, getProviderDetail, getDocumentFile, reviewVerification, changeStatus };
}

const providerAdminService = createProviderAdminService();
module.exports = { createProviderAdminService, providerAdminService, USER_STATUS_FOR_PROVIDER_STATUS };