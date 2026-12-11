const mongoose = require("mongoose");
const { SERVICE_COMPLETION_STATUSES } = require("../constants/enums");

const serviceCompletionSchema = new mongoose.Schema(
  {
    booking_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
      unique: true,
      index: true
    },
    provider_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Provider",
      index: true
    },
    customer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      index: true
    },
    start_datetime: {
      type: Date,
      default: null
    },
    completion_datetime: {
      type: Date,
      default: null
    },
    completion_confirmation: {
      type: Boolean,
      default: false
    },
    confirmed_by_customer_at: {
      type: Date,
      default: null
    },
    completion_notes: {
      type: String,
      trim: true,
      default: null
    },
    current_status: {
      type: String,
      enum: Object.values(SERVICE_COMPLETION_STATUSES),
      default: SERVICE_COMPLETION_STATUSES.IN_PROGRESS,
      index: true
    },
    review_eligibility: {
      type: Boolean,
      default: false,
      index: true
    },
    evidence_urls: [
      {
        type: String,
        trim: true
      }
    ],
    milestones: [
      {
        status: {
          type: String,
          enum: Object.values(SERVICE_COMPLETION_STATUSES),
          required: true
        },
        note: {
          type: String,
          trim: true,
          maxlength: 500,
          default: null
        },
        updated_by: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          required: true
        },
        updated_at: {
          type: Date,
          default: Date.now
        }
      }
    ],
    safety_checklist: [
      {
        label: {
          type: String,
          required: true,
          trim: true,
          maxlength: 200
        },
        completed: {
          type: Boolean,
          default: false
        },
        checked_by: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          default: null
        },
        checked_at: {
          type: Date,
          default: null
        }
      }
    ]
  },
  {
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" }
  }
);

module.exports = mongoose.model("ServiceCompletion", serviceCompletionSchema);
