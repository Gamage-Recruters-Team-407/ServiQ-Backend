const mongoose = require("mongoose");
const crypto = require("crypto");

const transactionSchema = new mongoose.Schema(
  {
    transaction_reference: {
      type: String,
      default: function () {
        const randomHex = crypto.randomBytes(3).toString("hex").toUpperCase();
        const datePrefix = new Date().toISOString().slice(0, 10).replace(/-/g, "");
        return `TXN-${datePrefix}-${randomHex}`;
      },
      unique: true,
      index: true,
      uppercase: true,
      trim: true
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true
    },
    booking_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      default: null,
      index: true
    },
    booking_reference: {
      type: String,
      trim: true,
      uppercase: true,
      default: ""
    },
    customer_email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true
    },
    service_id: {
      type: String,
      required: true,
      trim: true
    },
    service_name: {
      type: String,
      required: true,
      trim: true
    },
    service_category: {
      type: String,
      trim: true,
      default: ""
    },
    provider_id: {
      type: String,
      trim: true,
      default: ""
    },
    provider_name: {
      type: String,
      required: true,
      trim: true
    },
    provider_city: {
      type: String,
      trim: true,
      default: ""
    },
    unit: {
      type: String,
      trim: true,
      default: "service"
    },
    amount: {
      type: Number,
      required: true,
      min: 0
    },
    currency: {
      type: String,
      default: "LKR",
      uppercase: true,
      trim: true
    },
    card_brand: {
      type: String,
      trim: true,
      default: "Card"
    },
    card_last4: {
      type: String,
      trim: true,
      default: ""
    },
    cardholder_name: {
      type: String,
      trim: true,
      default: ""
    },
    status: {
      type: String,
      enum: ["Pending Verification", "Confirmed", "Failed"],
      default: "Pending Verification",
      index: true
    },
    confirmation_code_hash: {
      type: String,
      default: null,
      select: false
    },
    confirmation_code_expires_at: {
      type: Date,
      default: null
    },
    confirmed_at: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" }
  }
);

module.exports = mongoose.model("Transaction", transactionSchema);
