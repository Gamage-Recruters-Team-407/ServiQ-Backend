const mongoose = require("mongoose");
const AppError = require("../../utils/AppError");
const { USER_ROLES } = require("../../constants/enums");
const { Booking, Customer, Provider } = require("../../models");

function createBookingParticipantResolver({
  bookingModel = Booking,
  customerModel = Customer,
  providerModel = Provider
} = {}) {
  return async function resolveBookingParticipants({ bookingId, userId, userRole } = {}) {
    if (!mongoose.isValidObjectId(bookingId)) {
      throw new AppError("Invalid booking ID", 400, "INVALID_BOOKING_ID");
    }

    if (![USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER].includes(userRole)) {
      throw new AppError("Messaging is only available to customers and providers", 403, "FORBIDDEN");
    }

    const booking = await bookingModel
      .findById(bookingId)
      .select("customer_id provider_id booking_status")
      .lean();

    if (!booking) {
      throw new AppError("Booking not found", 404, "BOOKING_NOT_FOUND");
    }

    const [customer, provider] = await Promise.all([
      customerModel.findById(booking.customer_id).select("user_id").lean(),
      providerModel.findById(booking.provider_id).select("user_id").lean()
    ]);

    const customerUserId = customer?.user_id ? String(customer.user_id) : null;
    const providerUserId = provider?.user_id ? String(provider.user_id) : null;

    if (!customerUserId || !providerUserId) {
      throw new AppError("Booking participants could not be resolved", 404, "BOOKING_PARTICIPANTS_NOT_FOUND");
    }

    const authenticatedUserId = String(userId);
    let recipientUserId;

    if (userRole === USER_ROLES.CUSTOMER && authenticatedUserId === customerUserId) {
      recipientUserId = providerUserId;
    } else if (userRole === USER_ROLES.PROVIDER && authenticatedUserId === providerUserId) {
      recipientUserId = customerUserId;
    } else {
      throw new AppError("Booking not found", 404, "BOOKING_NOT_FOUND");
    }

    return {
      bookingId: String(booking._id),
      customerProfileId: String(booking.customer_id),
      providerProfileId: String(booking.provider_id),
      bookingStatus: booking.booking_status,
      customerUserId,
      providerUserId,
      senderUserId: authenticatedUserId,
      recipientUserId
    };
  };
}

const resolveBookingParticipants = createBookingParticipantResolver();

module.exports = {
  createBookingParticipantResolver,
  resolveBookingParticipants
};
