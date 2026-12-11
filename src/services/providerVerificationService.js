const fs = require("fs/promises");
const path = require("path");
const Provider = require("../models/Provider");
const { PROVIDER_TYPES, PROVIDER_VERIFICATION_STATUSES } = require("../constants/enums");
const { AppError } = require("../utils/authUtils");
const { resolveVerificationPath } = require("../utils/privateStorage");
const { validationError, pushHistory } = require("../utils/providerHelpers");
const { isProfileComplete, verificationLabel } = require("./providerService");

const DOC_SLOTS = [
  { key: "nic_front", label: "National ID - Front", hint: "JPG, PNG or PDF, max 5MB", required: true },
  { key: "nic_back", label: "National ID - Back", hint: "JPG, PNG or PDF, max 5MB", required: true },
  { key: "proof_of_address", label: "Proof of Address", hint: "Utility bill or bank statement", required: true },
  { key: "business_license", label: "Business License", hint: "Business accounts only", required: true, businessOnly: true },
  { key: "certificates", label: "Certificates", hint: "Trade or training certificates", required: false },
  { key: "selfie", label: "Selfie with ID", hint: "Helps us confirm it is you", required: false }
];
const slotsFor = (type) => DOC_SLOTS.filter((s) => !s.businessOnly || type === PROVIDER_TYPES.BUSINESS);
const labelFor = (key) => DOC_SLOTS.find((s) => s.key === key)?.label || key;
const removeFiles = (paths) => Promise.all(paths.filter(Boolean).map((p) => fs.unlink(p).catch(() => {})));

// After a rejection where the admin marked only some documents invalid, the provider re-uploads just those.
const isPartialResubmit = (provider) =>
  provider.verification_status === PROVIDER_VERIFICATION_STATUSES.REJECTED &&
  (provider.verification_documents || []).some((d) => d.review_status === "Valid");

// What each slot needs on the next submit: "accepted" (keep), "redo" (rejected, upload again) or "missing"
function slotState(provider, slot) {
  if (!isPartialResubmit(provider)) return "missing";
  const doc = (provider.verification_documents || []).find((d) => d.document_type === slot.key);
  if (!doc) return "missing";
  return doc.review_status === "Valid" ? "accepted" : "redo";
}
// A slot must be uploaded if it was rejected, or if it is required and nothing accepted is there
const mustUpload = (slot, state) => state === "redo" || (slot.required && state === "missing");

function createProviderVerificationService({ ProviderModel = Provider } = {}) {
  async function loadProvider(userId) {
    const provider = await ProviderModel.findOne({ user_id: userId });
    if (!provider) throw new AppError("Provider profile not found", 404, "PROVIDER_NOT_FOUND");
    return provider;
  }

  function toVerificationView(provider) {
    const label = verificationLabel(provider);
    const profileDone = isProfileComplete(provider);
    return {
      verification_status: label,
      rejection_reason: provider.verification_rejection_reason || null,
      profile_completed: profileDone,
      can_submit: profileDone && (label === "Not Submitted" || label === PROVIDER_VERIFICATION_STATUSES.REJECTED),
      partial_resubmit: isPartialResubmit(provider),
      slots: slotsFor(provider.provider_type).map((s) => {
        const state = slotState(provider, s);
        return { ...s, state, must_upload: mustUpload(s, state) };
      }),
      documents: (provider.verification_documents || []).map((d) => ({
        id: String(d._id),
        document_type: d.document_type,
        label: labelFor(d.document_type),
        uploaded_at: d.uploaded_at,
        review_status: d.review_status || "Pending"
      }))
    };
  }

  async function getMyVerification(userId) {
    return toVerificationView(await loadProvider(userId));
  }

  // files = req.files from multer.fields: { nic_front: [file], ... }
  async function submitVerification(userId, files) {
    const uploaded = Object.entries(files || {})
      .filter(([, list]) => list && list[0])
      .map(([key, list]) => ({ key, file: list[0] }));

    try {
      const provider = await loadProvider(userId);

      if (!isProfileComplete(provider))
        throw new AppError("Complete your profile before submitting documents.", 409, "PROFILE_INCOMPLETE");

      const hasDocs = (provider.verification_documents || []).length > 0;
      if (provider.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED)
        throw new AppError("Your account is already verified.", 409, "ALREADY_VERIFIED");
      if (
        [PROVIDER_VERIFICATION_STATUSES.PENDING, PROVIDER_VERIFICATION_STATUSES.UNDER_REVIEW].includes(provider.verification_status) &&
        hasDocs
      )
        throw new AppError("Your documents are already being reviewed.", 409, "ALREADY_SUBMITTED");

      const slots = slotsFor(provider.provider_type).map((s) => ({ ...s, state: slotState(provider, s) }));
      // Accepted documents are kept; only the other slots can take a new file
      const allowedKeys = new Set(slots.filter((s) => s.state !== "accepted").map((s) => s.key));
      const errors = slots
        .filter((s) => mustUpload(s, s.state) && !uploaded.some((u) => u.key === s.key))
        .map((s) => ({ field: s.key, message: s.state === "redo" ? `${s.label} was rejected. Upload it again.` : `${s.label} is required.` }));
      if (errors.length) throw validationError(errors);

      const accepted = uploaded.filter((u) => allowedKeys.has(u.key));
      const rejectedFiles = uploaded.filter((u) => !allowedKeys.has(u.key)).map((u) => u.file.path);
      const newKeys = new Set(accepted.map((u) => u.key));
      const existing = provider.verification_documents || [];
      // Keep accepted documents (partial re-submit only). Everything else is replaced and its file removed.
      const kept = existing.filter((d) => d.review_status === "Valid" && isPartialResubmit(provider) && !newKeys.has(d.document_type));
      const keptIds = new Set(kept.map((d) => String(d._id)));
      const oldPaths = existing.filter((d) => !keptIds.has(String(d._id))).map((d) => resolveVerificationPath(d.document_url));
      const from = verificationLabel(provider);

      provider.verification_documents = [
        ...kept.map((d) => (typeof d.toObject === "function" ? d.toObject() : d)),
        ...accepted.map(({ key, file }) => ({
          document_type: key,
          document_url: `${userId}/${file.filename}`, // relative to the private verification folder
          uploaded_at: new Date(),
          review_status: "Pending"
        }))
      ];
      provider.verification_status = PROVIDER_VERIFICATION_STATUSES.PENDING;
      provider.verification_rejection_reason = undefined;
      provider.verification_reviewed_by = null;
      provider.verification_reviewed_at = null;
      pushHistory(provider, { type: "verification", from, to: "Pending", reason: "Documents submitted", by: userId, byName: "Provider" });
      await provider.save();

      await removeFiles([...oldPaths, ...rejectedFiles]);
      return toVerificationView(provider);
    } catch (error) {
      await removeFiles(uploaded.map((u) => u.file.path)); // do not keep files from a failed submit
      throw error;
    }
  }

  // The provider can open only their OWN documents (looked up by the logged-in user id).
  async function getMyDocumentFile(userId, docId) {
    const provider = await loadProvider(userId);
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

  return { getMyVerification, submitVerification, getMyDocumentFile };
}

const providerVerificationService = createProviderVerificationService();
module.exports = { createProviderVerificationService, providerVerificationService, DOC_SLOTS, labelFor };