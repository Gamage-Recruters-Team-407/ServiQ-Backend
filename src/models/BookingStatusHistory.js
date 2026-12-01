const mongoose = require("mongoose");
const { BOOKING_STATUSES } = require("../constants/enums");

// Creates one record every time a booking's status changes (who changed it, when, and why).
// This is append-only: records can be added, but they cannot be modified or deleted.
const ACTOR_TYPES = ["customer", "provider", "admin", "system"];

const bookingStatusHistorySchema = new mongoose.Schema(
  {
    booking_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
      index: true
    },
    from_status: {
      type: String,
      enum: [...Object.values(BOOKING_STATUSES), null],
      default: null // No previous status when a booking is first created
    },
    to_status: {
      type: String,
      enum: Object.values(BOOKING_STATUSES),
      required: true
    },
    changed_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null // Null if the change was made by the system
    },
    changed_by_role: {
      type: String,
      enum: ACTOR_TYPES,
      required: true
    },
    reason: { type: String, trim: true, default: null },
    note: { type: String, trim: true, default: null },
    changed_at: { type: Date, default: Date.now, index: true }
  },
  {
    timestamps: { createdAt: "created_at", updatedAt: false }
  }
);

bookingStatusHistorySchema.index({ booking_id: 1, changed_at: 1 });

bookingStatusHistorySchema.pre("save", function () {
  if (!this.isNew) throw new Error("Booking status history cannot be modified");
});

["updateOne", "updateMany", "findOneAndUpdate", "replaceOne"].forEach((op) => {
  bookingStatusHistorySchema.pre(op, function () {
    throw new Error("Booking status history cannot be modified");
  });
});

["deleteOne", "deleteMany", "findOneAndDelete"].forEach((op) => {
  bookingStatusHistorySchema.pre(op, { document: false, query: true }, function () {
    throw new Error("Booking status history cannot be deleted");
  });
});

module.exports = mongoose.model("BookingStatusHistory", bookingStatusHistorySchema);
module.exports.ACTOR_TYPES = ACTOR_TYPES;