const mongoose = require("mongoose");
const {
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../constants/enums");

const providerSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true
    },
    provider_type: {
      type: String,
      enum: Object.values(PROVIDER_TYPES),
      default: PROVIDER_TYPES.INDIVIDUAL,
      required: true
    },
    business_information: {
      business_name: { type: String, trim: true },
      registration_number: { type: String, trim: true },
      tax_id: { type: String, trim: true },
      contact_email: { type: String, trim: true, lowercase: true },
      contact_phone: { type: String, trim: true },
      business_address: { type: String, trim: true },
      website: { type: String, trim: true },
      description: { type: String, trim: true }
    },
    experience: {
      years_of_experience: { type: Number, default: 0, min: 0 },
      qualifications: [{ type: String, trim: true }],
      skills: [{ type: String, trim: true }],
      bio: { type: String, trim: true }
    },
    coverage_area: {
      cities: [{ type: String, trim: true }],
      regions: [{ type: String, trim: true }],
      areas: [{ type: String, trim: true }], // NEW: Area / Sub Area (Figma)
      radius_km: { type: Number, default: 25 },
      location: {
        type: { type: String, enum: ["Point"], default: "Point" },
        coordinates: { type: [Number], default: [0, 0] } // [longitude, latitude]
      }
    },
    // NEW: service categories offered (Dev4's ServiceCategory model)
    service_category_ids: [{ type: mongoose.Schema.Types.ObjectId, ref: "ServiceCategory" }],
    // NEW: true once Step 1 (profile setup) is saved with all required fields
    profile_completed: { type: Boolean, default: false, index: true },
    verification_status: {
      type: String,
      enum: Object.values(PROVIDER_VERIFICATION_STATUSES),
      default: PROVIDER_VERIFICATION_STATUSES.PENDING,
      index: true
    },
    verification_documents: [
      {
        document_type: { type: String, trim: true },
        document_url: { type: String, trim: true },
        uploaded_at: { type: Date, default: Date.now },
        verified_at: { type: Date, default: null },
        verified_by: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        // Admin result for this one document. "Invalid" documents must be uploaded again after a rejection.
        review_status: { type: String, enum: ["Pending", "Valid", "Invalid"], default: "Pending" }
      }
    ],
    // NEW: set when admin rejects verification
    verification_rejection_reason: { type: String, trim: true },
    verification_reviewed_by: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    verification_reviewed_at: { type: Date, default: null },
    account_status: {
      type: String,
      enum: Object.values(PROVIDER_ACCOUNT_STATUSES),
      default: PROVIDER_ACCOUNT_STATUSES.PENDING,
      index: true
    },
    rating_average: { type: Number, default: 0, min: 0, max: 5 },
    rating_count: { type: Number, default: 0, min: 0 },
    // NEW: audit trail of verification / account status changes
    status_history: [
      {
        type: { type: String, enum: ["verification", "account"] },
        from: { type: String },
        to: { type: String },
        reason: { type: String, trim: true },
        by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        by_name: { type: String },
        at: { type: Date, default: Date.now }
      }
    ]
  },
  { timestamps: { createdAt: "created_at", updatedAt: "updated_at" } }
);

providerSchema.index({ "coverage_area.location": "2dsphere" });
providerSchema.index({ rating_average: -1 });
// Same registration number cannot be used by two providers (providers without one are ignored)
providerSchema.index({ "business_information.registration_number": 1 }, { unique: true, sparse: true });

module.exports = mongoose.model("Provider", providerSchema);