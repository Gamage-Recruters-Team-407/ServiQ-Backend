
const Customer = require("../models/Customer");
const Booking = require("../models/Booking");
const ServiceCompletion = require("../models/ServiceCompletion");
const Review = require("../models/Review");

// =====================================
// DATABASE ADAPTERS
// =====================================

function createReviewDbAdapters() {
  return {

    // 1. Find customer using logged-in User ID
    getCustomerByUserId: (userId) =>
      Customer.findOne({
        user_id: userId
      }).lean(),

    // 2. Find booking - Dev 07
    getBookingById: (bookingId) =>
      Booking.findById(bookingId).lean(),

    // 3. Find service completion - Dev 12
    getCompletionByBookingId: (bookingId) =>
      ServiceCompletion.findOne({
        booking_id: bookingId
      }).lean(),

    // 4. Check existing review - Dev 13
    getReviewByBookingId: (bookingId) =>
      Review.findOne({
        booking_id: bookingId
      }).lean()

  };
}

// =====================================
// EXPORT
// =====================================

module.exports = {
  createReviewDbAdapters
};
