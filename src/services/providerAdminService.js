const fs = require("fs/promises");
const path = require("path");
const mongoose = require("mongoose");
const User = require("../models/User");
const Provider = require("../models/Provider");
const {
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES: V,
  PROVIDER_ACCOUNT_STATUSES: S
} = require("../constants/enums");
const { AppError } = require("../utils/authUtils");
const { resolveVerificationPath } = require("../utils/privateStorage");
const { validationError, pushHistory } = require("../utils/providerHelpers");
const { toOwnView, verificationLabel } = require("./providerService");
const { labelFor } = require("./providerVerificationService");

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NOT_SUBMITTED = "Not Submitted";

// Maps the UI verification filter to a Mongo filter ("Not Submitted" is derived: Pending + no documents)
function verificationFilter(value) {
  if (value === NOT_SUBMITTED) return { verification_status: V.PENDING, "verification_documents.0": { $exists: false } };
  if (value === V.PENDING) return { verification_status: V.PENDING, "verification_documents.0": { $exists: true } };
  if (Object.values(V).includes(value)) return { verification_status: value };
  return null;
}

function createProviderAdminService({ UserModel = User, ProviderModel = Provider } = {}) {
  async function loadProvider(providerId) {
    if (!mongoose.isValidObjectId(providerId)) throw new AppError("Provider not found", 404, "PROVIDER_NOT_FOUND");
    const provider = await ProviderModel.findById(providerId);
    if (!provider) throw new AppError("Provider not found", 404, "PROVIDER_NOT_FOUND");
    return provider;
  }

  async function toDetailView(provider) {
    const user = await UserModel.findById(provider.user_id);
    return {
      ...toOwnView(provider, user),
      documents: (provider.verification_documents || []).map((d) => ({
        id: String(d._id),
        document_type: d.document_type,
        label: labelFor(d.document_type),
        uploaded_at: d.uploaded_at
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

  async function reviewVerification(admin, providerId, { action, reason }) {
    const provider = await loadProvider(providerId);
    const reviewable =
      [V.PENDING, V.UNDER_REVIEW].includes(provider.verification_status) && (provider.verification_documents || []).length > 0;
    if (!reviewable) throw new AppError("There is no pending verification to review.", 409, "NOT_REVIEWABLE");

    const from = verificationLabel(provider);
    const now = new Date();
    if (action === "approve") {
      provider.verification_status = V.VERIFIED;
      provider.verification_rejection_reason = undefined;
      if (provider.account_status === S.PENDING) provider.account_status = S.ACTIVE;
      provider.verification_documents.forEach((d) => { d.verified_at = now; d.verified_by = admin._id; });
    } else {
      if (!reason || !reason.trim()) throw validationError([{ field: "reason", message: "Enter a reason for rejecting." }]);
      provider.verification_status = V.REJECTED;
      provider.verification_rejection_reason = reason.trim();
    }
    provider.verification_reviewed_by = admin._id;
    provider.verification_reviewed_at = now;
    pushHistory(provider, {
      type: "verification", from, to: provider.verification_status, reason: action === "reject" ? reason : "Approved",
      by: admin._id, byName: `${admin.first_name || ""} ${admin.last_name || ""}`.trim() || "Admin"
    });
    await provider.save();
    return toDetailView(provider);
  }

  async function changeStatus(admin, providerId, { status, reason }) {
    const provider = await loadProvider(providerId);
    if (provider.account_status === status) throw new AppError(`Provider is already ${status}.`, 409, "STATUS_UNCHANGED");
    if (status === S.ACTIVE && provider.verification_status !== V.VERIFIED)
      throw new AppError("A provider must be verified before activation.", 409, "NOT_VERIFIED");
    if (status !== S.ACTIVE && !(reason && reason.trim()))
      throw validationError([{ field: "reason", message: "Enter a reason for this status change." }]);

    const from = provider.account_status;
    provider.account_status = status;
    pushHistory(provider, {
      type: "account", from, to: status, reason, by: admin._id,
      byName: `${admin.first_name || ""} ${admin.last_name || ""}`.trim() || "Admin"
    });
    await provider.save();
    return toDetailView(provider);
  }

  return { listProviders, getProviderDetail, getDocumentFile, reviewVerification, changeStatus };
}

const providerAdminService = createProviderAdminService();
module.exports = { createProviderAdminService, providerAdminService };