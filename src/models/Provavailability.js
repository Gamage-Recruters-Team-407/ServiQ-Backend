// models/Availability.js
const mongoose = require("mongoose");

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/; // HH:mm (24h)
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/; // YYYY-MM-DD

const availabilitySchema = new mongoose.Schema(
  {
    provider: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    date: {
      type: String,
      required: [true, "Date is required"],
      match: [DATE_REGEX, "Date must be in YYYY-MM-DD format"],
    },
    startTime: {
      type: String,
      required: [true, "Start time is required"],
      match: [TIME_REGEX, "Start time must be in HH:mm format"],
    },
    endTime: {
      type: String,
      required: [true, "End time is required"],
      match: [TIME_REGEX, "End time must be in HH:mm format"],
    },
    note: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

availabilitySchema.index({ provider: 1, date: 1, startTime: 1 });

module.exports = mongoose.model("Availability", availabilitySchema);
module.exports.TIME_REGEX = TIME_REGEX;
module.exports.DATE_REGEX = DATE_REGEX;
