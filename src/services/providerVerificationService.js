const fs = require("fs/promises");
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
      slots: slotsFor(provider.provider_type),
      documents: (provider.verification_documents || []).map((d) => ({
        id: String(d._id),
        document_type: d.document_type,
        label: labelFor(d.document_type),
        uploaded_at: d.uploaded_at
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

      const slots = slotsFor(provider.provider_type);
      const allowedKeys = new Set(slots.map((s) => s.key));
      const errors = slots
        .filter((s) => s.required && !uploaded.some((u) => u.key === s.key))
        .map((s) => ({ field: s.key, message: `${s.label} is required.` }));
      if (errors.length) throw validationError(errors);

      const accepted = uploaded.filter((u) => allowedKeys.has(u.key));
      const rejectedFiles = uploaded.filter((u) => !allowedKeys.has(u.key)).map((u) => u.file.path);
      const oldPaths = (provider.verification_documents || []).map((d) => resolveVerificationPath(d.document_url));
      const from = verificationLabel(provider);

      provider.verification_documents = accepted.map(({ key, file }) => ({
        document_type: key,
        document_url: `${userId}/${file.filename}`, // relative to the private verification folder
        uploaded_at: new Date()
      }));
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

  return { getMyVerification, submitVerification };
}

const providerVerificationService = createProviderVerificationService();
module.exports = { createProviderVerificationService, providerVerificationService, DOC_SLOTS, labelFor };