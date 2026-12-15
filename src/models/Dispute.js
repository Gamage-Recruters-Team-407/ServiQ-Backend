
const mongoose = require("mongoose");
const crypto = require("crypto");

const {
  DISPUTE_CATEGORIES,
  DISPUTE_STATUSES,
  DISPUTE_RESOLUTION_OUTCOMES
} = require("../constants/enums");

const evidenceSchema = new mongoose.Schema({
  uploaded_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  uploaded_by_role: String,
  file_name: { type: String, required: true },
  file_url: { type: String, required: true },
  public_id: { type: String, required: true },
  resource_type: {
    type: String,
    enum: ["image", "raw"],
    required: true
  },
  delivery_type: {
    type: String,
    default: "authenticated"
  },
  format: String,
  file_size: Number,
  description: { type: String, maxlength: 500 },
  uploaded_at: { type: Date, default: Date.now }
});

const historySchema = new mongoose.Schema({
  action: { type: String, required: true },
  previous_status: String,
  new_status: String,
  performed_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  performed_by_role: String,
  description: String,
  created_at: { type: Date, default: Date.now }
});

const disputeSchema = new mongoose.Schema(
  {
    dispute_reference: {
      type: String,
      unique: true,
      index: true,
      default: () => {
        const random = crypto.randomBytes(3).toString("hex").toUpperCase();
        const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
        return `DSP-${date}-${random}`;
      }
    },

    booking_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
      index: true
    },

    service_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Service",
      required: true
    },

    customer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true
    },

    provider_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Provider",
      required: true,
      index: true
    },

    payment_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null
    },

    raised_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },

    raised_by_role: {
      type: String,
      required: true
    },

    category: {
      type: String,
      enum: Object.values(DISPUTE_CATEGORIES),
      required: true
    },

    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150
    },

    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000
    },

    status: {
      type: String,
      enum: Object.values(DISPUTE_STATUSES),
      default: DISPUTE_STATUSES.SUBMITTED,
      index: true
    },

    priority: {
      type: String,
      enum: ["Low", "Medium", "High", "Urgent"],
      default: "Medium"
    },

    assigned_reviewer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },

    evidence: [evidenceSchema],

    investigation: {
      findings: { type: String, default: "" },
      started_at: Date,
      completed_at: Date,

      internal_notes: [{
        admin_id: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User"
        },
        note: String,
        created_at: { type: Date, default: Date.now }
      }],

      information_requests: [{
        requested_from: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User"
        },
        requested_from_role: String,
        message: String,
        requested_by: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User"
        },
        response: String,
        responded_at: Date,
        created_at: { type: Date, default: Date.now }
      }]
    },

    resolution: {
      outcome: {
        type: String,
        enum: [...Object.values(DISPUTE_RESOLUTION_OUTCOMES), null],
        default: null
      },
      description: String,
      corrective_action: String,
      resolved_by: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
      },
      resolved_at: Date,
      financial_adjustment: {
        type: {
          type: String,
          enum: ["Refund", "Compensation", "Commission Adjustment", "None"],
          default: "None"
        },
        adjustment_reference: String
      }
    },

    history: [historySchema],

    closed_at: Date,
    closed_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    }
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at"
    }
  }
);

disputeSchema.index({ customer_id: 1, status: 1 });
disputeSchema.index({ provider_id: 1, status: 1 });
disputeSchema.index({ created_at: -1 });

module.exports = mongoose.model("Dispute", disputeSchema);
