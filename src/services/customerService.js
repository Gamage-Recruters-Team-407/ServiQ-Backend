const {
  User,
  Customer,
  Booking,
  Schedule,
  Review,
  Service
} = require("../models");
const { USER_ROLES, BOOKING_STATUSES, SCHEDULE_STATUSES, REVIEW_STATUSES, SERVICE_STATUSES } =
  require("../constants/enums");
const { AppError } = require("../utils/authUtils");

function getId(value) {
  return String(value?._id || value?.id || value || "");
}

function getPlainObject(value) {
  return typeof value?.toObject === "function" ? value.toObject() : value || {};
}

function mapProfile(user, customer) {
  const details = customer.profile_details || {};
  const address = details.address || {};
  const preferences = customer.preferences || {};

  return {
    firstName: details.first_name || user.first_name,
    lastName: details.last_name || user.last_name,
    email: user.email,
    phone: details.phone_number || user.phone_number || "",
    address: address.street || "",
    city: address.city || "",
    emailUpdates: preferences.email_updates ?? true,
    bookingAlerts: preferences.booking_alerts ?? true,
    profileImage: user.profile_image || details.avatar_url || null,
    accountStatus: user.account_status,
    memberSince: user.created_at || null
  };
}

function mapPopularService(service, bookingCount = 0) {
  const price = service.price || {};
  const currency = price.currency || "LKR";
  const priceLabel =
    price.pricing_type === "Quote" || price.amount == null
      ? "Request a quote"
      : `From ${currency} ${price.amount.toLocaleString("en-LK")}`;

  return {
    id: getId(service),
    title: service.name,
    category: service.category_id?.name || "Services",
    priceAmount: price.amount ?? null,
    currency,
    pricingType: price.pricing_type || "Fixed",
    priceLabel,
    iconUrl: service.category_id?.icon_url || null,
    bookingCount
  };
}

function createCustomerService({
  UserModel = User,
  CustomerModel = Customer,
  BookingModel = Booking,
  ScheduleModel = Schedule,
  ReviewModel = Review,
  ServiceModel = Service,
  now = () => new Date()
} = {}) {
  async function findCustomer(user) {
    if (user?.user_role !== USER_ROLES.CUSTOMER) {
      throw new AppError("Customer account required.", 403, "CUSTOMER_ACCESS_REQUIRED");
    }

    const customer = await CustomerModel.findOne({ user_id: user._id });
    if (!customer) {
      throw new AppError("Customer profile not found.", 404, "CUSTOMER_PROFILE_NOT_FOUND");
    }
    return customer;
  }

  async function getProfile(user) {
    const customer = await findCustomer(user);
    return mapProfile(user, customer);
  }

  async function updateProfile(user, input) {
    const customer = await findCustomer(user);
    const email = input.email.trim().toLowerCase();

    if (email !== user.email) {
      const existingUser = await UserModel.findOne({
        email,
        _id: { $ne: user._id }
      });
      if (existingUser) {
        throw new AppError(
          "An account with this email address already exists.",
          409,
          "DUPLICATE_EMAIL"
        );
      }
    }

    user.first_name = input.firstName;
    user.last_name = input.lastName;
    user.email = email;
    user.phone_number = input.phone || undefined;
    await user.save();

    const profileDetails = getPlainObject(customer.profile_details);
    const address = getPlainObject(profileDetails.address);
    customer.profile_details = {
      ...profileDetails,
      first_name: input.firstName,
      last_name: input.lastName,
      phone_number: input.phone,
      address: {
        ...address,
        street: input.address,
        city: input.city
      }
    };

    const preferences = getPlainObject(customer.preferences);
    customer.preferences = {
      ...preferences,
      email_updates: input.emailUpdates,
      booking_alerts: input.bookingAlerts
    };

    await customer.save();
    return mapProfile(user, customer);
  }

  async function getUpcomingBooking(customer) {
    const eligibleStatuses = [
      BOOKING_STATUSES.ACCEPTED,
      BOOKING_STATUSES.CONFIRMED,
      BOOKING_STATUSES.IN_PROGRESS
    ];
    const bookings = await BookingModel.find({
      customer_id: customer._id,
      booking_status: { $in: eligibleStatuses }
    })
      .populate("service_id", "name")
      .populate({
        path: "provider_id",
        populate: { path: "user_id", select: "first_name last_name" }
      })
      .sort({ requested_at: 1 });

    if (bookings.length === 0) return null;

    const schedules = await ScheduleModel.find({
      booking_id: { $in: bookings.map((booking) => booking._id) },
      scheduled_start: { $gte: now() },
      schedule_status: {
        $nin: [SCHEDULE_STATUSES.CANCELLED, SCHEDULE_STATUSES.COMPLETED]
      }
    }).sort({ scheduled_start: 1 });

    const schedule = schedules[0];
    if (!schedule) return null;

    const booking = bookings.find(
      (candidate) => getId(candidate) === getId(schedule.booking_id)
    );
    if (!booking) return null;

    const providerUser = booking.provider_id?.user_id;
    const location = booking.service_location || {};

    return {
      bookingId: getId(booking),
      serviceName: booking.service_id?.name || "Service booking",
      providerName: providerUser
        ? `${providerUser.first_name || ""} ${providerUser.last_name || ""}`.trim()
        : "Service provider",
      scheduledStart: schedule.scheduled_start,
      scheduledEnd: schedule.scheduled_end,
      status: booking.booking_status,
      address: [location.address, location.city].filter(Boolean).join(", "),
      amount: booking.total_amount,
      currency: booking.currency || "LKR"
    };
  }

  async function getPopularServices() {
    const bookingCounts = await BookingModel.aggregate([
      {
        $match: {
          booking_status: {
            $nin: [BOOKING_STATUSES.CANCELLED, BOOKING_STATUSES.REJECTED]
          }
        }
      },
      { $group: { _id: "$service_id", bookingCount: { $sum: 1 } } },
      { $sort: { bookingCount: -1, _id: 1 } },
      { $limit: 3 }
    ]);

    if (bookingCounts.length === 0) {
      const services = await ServiceModel.find({ status: SERVICE_STATUSES.ACTIVE })
        .sort({ created_at: -1 })
        .limit(3)
        .populate("category_id", "name icon_url");
      return services.map((service) => mapPopularService(service));
    }

    const countsById = new Map(
      bookingCounts.map((entry) => [getId(entry._id), entry.bookingCount])
    );
    const services = await ServiceModel.find({
      _id: { $in: bookingCounts.map((entry) => entry._id) },
      status: SERVICE_STATUSES.ACTIVE
    }).populate("category_id", "name icon_url");
    const servicesById = new Map(services.map((service) => [getId(service), service]));

    return bookingCounts
      .map((entry) => {
        const service = servicesById.get(getId(entry._id));
        return service ? mapPopularService(service, countsById.get(getId(entry._id))) : null;
      })
      .filter(Boolean);
  }

  async function getDashboard(user) {
    const customer = await findCustomer(user);
    const [totalBookings, completedServices, reviewStats, upcomingBooking, popularServices] =
      await Promise.all([
        BookingModel.countDocuments({ customer_id: customer._id }),
        BookingModel.countDocuments({
          customer_id: customer._id,
          booking_status: BOOKING_STATUSES.COMPLETED
        }),
        ReviewModel.aggregate([
          {
            $match: {
              customer_id: customer._id,
              review_status: {
                $nin: [REVIEW_STATUSES.REJECTED, REVIEW_STATUSES.REMOVED]
              }
            }
          },
          {
            $group: {
              _id: null,
              averageRating: { $avg: "$rating_value" },
              reviewCount: { $sum: 1 }
            }
          }
        ]),
        getUpcomingBooking(customer),
        getPopularServices()
      ]);

    return {
      stats: {
        totalBookings,
        completedServices,
        averageRating:
          reviewStats[0]?.averageRating == null
            ? null
            : Number(reviewStats[0].averageRating.toFixed(1)),
        reviewCount: reviewStats[0]?.reviewCount ?? 0
      },
      upcomingBooking,
      popularServices
    };
  }

  return {
    getDashboard,
    getProfile,
    updateProfile
  };
}

const customerService = createCustomerService();

module.exports = {
  createCustomerService,
  customerService,
  mapProfile,
  mapPopularService
};
