
const Customer = require("../models/Customer");
const Booking = require("../models/Booking");
const ServiceCompletion = require("../models/ServiceCompletion");
const Review = require("../models/Review");

// Reads MongoDB models directly.
// When Dev 7 and Dev 12 finalize their services,
// verify that they persist the same records.

function createReviewDbAdapters() {
  return {
    getCustomerByUserId: (userId) =>
      Customer.findOne({ user_id: userId }).lean(),

    getBookingById: (bookingId) =>
      Booking.findById(bookingId).lean(),

    getCompletionByBookingId: (bookingId) =>
      ServiceCompletion.findOne({
        booking_id: bookingId
      }).lean(),

    getReviewByBookingId: (bookingId) =>
      Review.findOne({
        booking_id: bookingId
      }).lean()
  };
}

module.exports = { createReviewDbAdapters };
