const mongoose = require("mongoose");
const User = require("../models/User");
const Provider = require("../models/Provider");
const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const Provavailability = require("../models/Provavailability");
const Review = require("../models/Review");
const Booking = require("../models/Booking");
const Customer = require("../models/Customer");
const {
  PROVIDER_TYPES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES,
  SERVICE_STATUSES,
  PRICING_TYPES,
  REVIEW_STATUSES,
  BOOKING_STATUSES
} = require("../constants/enums");
const { AppError } = require("../utils/authUtils");

const MAX_COMPARE = 3;
const LOCAL_TIME_ZONE = "Asia/Colombo";
const PRICING_BASIS = {
  [PRICING_TYPES.FIXED]: { label: "Fixed rate per task", unit: "task" },
  [PRICING_TYPES.HOURLY]: { label: "Hourly rate", unit: "hour" },
  [PRICING_TYPES.QUOTE]: { label: "Quote after inspection", unit: "quote" }
};

const todayInSriLanka = (date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: LOCAL_TIME_ZONE }).format(date);

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function nextOpenSlot(slots, now) {
  const today = todayInSriLanka(now);
  const upcoming = slots
    .filter((slot) => slot.isActive && slot.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))[0];

  if (!upcoming) return null;
  const daysFromToday = Math.max(
    0,
    Math.round((Date.parse(`${upcoming.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)
  );
  return {
    date: upcoming.date,
    time: upcoming.startTime,
    starts_at: `${upcoming.date}T${upcoming.startTime}:00+05:30`,
    days_from_today: daysFromToday
  };
}

function availabilityFor(slot) {
  if (!slot) return { status: "unavailable", label: "No open slots listed" };
  if (slot.days_from_today === 0) return { status: "available_today", label: "Available today" };
  if (slot.days_from_today === 1) return { status: "available_tomorrow", label: "Available tomorrow" };
  return { status: "limited", label: `Limited (in ${slot.days_from_today} days)` };
}

function parseIds(rawIds) {
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (!ids.length) throw new AppError("Provide at least one provider id in ?ids=", 400, "VALIDATION_ERROR");
  if (ids.length > MAX_COMPARE) throw new AppError(`You can compare up to ${MAX_COMPARE} providers.`, 400, "VALIDATION_ERROR");
  if (ids.some((id) => !mongoose.isValidObjectId(id))) {
    throw new AppError("One or more provider ids are invalid.", 400, "INVALID_IDENTIFIER");
  }
  return ids;
}

function createProviderCompareService({
  UserModel = User,
  ProviderModel = Provider,
  ServiceModel = Service,
  ServiceCategoryModel = ServiceCategory,
  AvailabilityModel = Provavailability,
  ReviewModel = Review,
  BookingModel = Booking,
  CustomerModel = Customer,
  clock = () => new Date()
} = {}) {
  async function loadFeedback(providerIds) {
    const [reviewRows, bookingRows] = await Promise.all([
      ReviewModel.aggregate([
        { $match: { provider_id: { $in: providerIds }, review_status: REVIEW_STATUSES.PUBLISHED } },
        { $sort: { submitted_at: -1 } },
        {
          $group: {
            _id: "$provider_id",
            count: { $sum: 1 },
            average: { $avg: "$rating_value" },
            recent: {
              $push: {
                rating: "$rating_value",
                text: "$review_text",
                customer_id: "$customer_id",
                submitted_at: "$submitted_at"
              }
            }
          }
        },
        { $project: { count: 1, average: 1, recent: { $slice: ["$recent", 3] } } }
      ]),
      BookingModel.aggregate([
        { $match: { provider_id: { $in: providerIds }, booking_status: BOOKING_STATUSES.COMPLETED } },
        { $group: { _id: { provider: "$provider_id", customer: "$customer_id" }, jobs: { $sum: 1 } } },
        {
          $group: {
            _id: "$_id.provider",
            customers: { $sum: 1 },
            repeat_customers: { $sum: { $cond: [{ $gte: ["$jobs", 2] }, 1, 0] } },
            completed_jobs: { $sum: "$jobs" }
          }
        }
      ])
    ]);

    const customersById = new Map();
    const customerIds = [...new Set(reviewRows.flatMap((row) => row.recent.map((review) => String(review.customer_id))))];
    if (customerIds.length) {
      const customers = await CustomerModel.find({ _id: { $in: customerIds } }).select("user_id profile_details").lean();
      const userIds = customers.map((customer) => customer.user_id).filter(Boolean);
      const users = userIds.length
        ? await UserModel.find({ _id: { $in: userIds } }).select("_id first_name last_name").lean()
        : [];
      const userById = new Map(users.map((user) => [String(user._id), user]));
      for (const customer of customers) {
        const user = userById.get(String(customer.user_id));
        const first = user?.first_name || customer.profile_details?.first_name;
        const last = user?.last_name || customer.profile_details?.last_name;
        customersById.set(String(customer._id), first ? `${first}${last ? ` ${last.charAt(0).toUpperCase()}.` : ""}` : "Verified customer");
      }
    }

    const reviewsByProvider = new Map(reviewRows.map((row) => [String(row._id), row]));
    const bookingsByProvider = new Map(bookingRows.map((row) => [String(row._id), row]));
    return {
      reviewsByProvider,
      bookingsByProvider,
      customersById
    };
  }

  async function compareProviders(rawIds = []) {
    const ids = parseIds(rawIds);
    const providerObjectIds = ids.map((id) => new mongoose.Types.ObjectId(id));
    const providers = await ProviderModel.find({
      _id: { $in: providerObjectIds },
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
    }).lean();
    const providerById = new Map(providers.map((provider) => [String(provider._id), provider]));
    const ordered = ids.map((id) => providerById.get(id)).filter(Boolean);
    if (!ordered.length) {
      throw new AppError("No eligible providers found for comparison.", 404, "PROVIDER_NOT_FOUND");
    }

    const providerIds = ordered.map((provider) => provider._id);
    const userIds = ordered.map((provider) => provider.user_id).filter(Boolean);
    const [users, services, availability, feedback] = await Promise.all([
      UserModel.find({ _id: { $in: userIds } }).select("_id first_name last_name profile_image").lean(),
      ServiceModel.find({
        provider_id: { $in: providerIds },
        status: SERVICE_STATUSES.ACTIVE
      })
        .sort({ "price.amount": 1 })
        .lean(),
      AvailabilityModel.find({
        provider: { $in: userIds },
        date: { $gte: todayInSriLanka(clock()) },
        isActive: true
      })
        .sort({ date: 1, startTime: 1 })
        .lean(),
      loadFeedback(providerIds)
    ]);

    const categories = [...new Set(services.map((service) => String(service.category_id)))].length
      ? await ServiceCategoryModel.find({
          _id: { $in: [...new Set(services.map((service) => String(service.category_id)))] }
        }).select("_id name").lean()
      : [];
    const userById = new Map(users.map((user) => [String(user._id), user]));
    const categoryById = new Map(categories.map((category) => [String(category._id), category.name]));
    const servicesByProvider = groupBy(services, (service) => String(service.provider_id));
    const availabilityByUser = groupBy(availability, (slot) => String(slot.provider));

    const compared = ordered.map((provider) => {
      const id = String(provider._id);
      const user = userById.get(String(provider.user_id));
      const experience = provider.experience || {};
      const coverage = provider.coverage_area || {};
      const providerServices = servicesByProvider.get(id) || [];
      const cheapest = providerServices[0] || null;
      const priceBasis = PRICING_BASIS[cheapest?.price?.pricing_type] || null;
      const categoriesForProvider = [...new Set(providerServices.map((service) => categoryById.get(String(service.category_id))).filter(Boolean))];
      const reviewStats = feedback.reviewsByProvider.get(id);
      const bookingStats = feedback.bookingsByProvider.get(id);
      const slot = nextOpenSlot(availabilityByUser.get(String(provider.user_id)) || [], clock());

      return {
        id,
        user_id: String(provider.user_id),
        name: provider.provider_type === PROVIDER_TYPES.BUSINESS && provider.business_information?.business_name
          ? provider.business_information.business_name
          : [user?.first_name, user?.last_name].filter(Boolean).join(" ") || "Provider",
        profile_image: user?.profile_image || null,
        provider_type: provider.provider_type,
        category: (cheapest && categoryById.get(String(cheapest.category_id))) || categoriesForProvider[0] || null,
        categories: categoriesForProvider,
        city: coverage.cities?.[0] || null,
        service_area: {
          cities: coverage.cities || [],
          regions: coverage.regions || [],
          areas: coverage.areas || [],
          radius_km: coverage.radius_km ?? null
        },
        years: experience.years_of_experience ?? 0,
        bio: experience.bio || null,
        skills: experience.skills || [],
        verified: provider.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED,
        verification_documents: [...new Set((provider.verification_documents || []).map((document) => document.document_type).filter(Boolean))],
        services_offered: [...new Set(providerServices.map((service) => service.name))],
        service: cheapest ? {
          id: String(cheapest._id),
          name: cheapest.name,
          duration_minutes: cheapest.duration_minutes ?? 60
        } : null,
        pricing: {
          starting_price: cheapest?.price?.amount ?? null,
          currency: cheapest?.price?.currency || "LKR",
          pricing_type: cheapest?.price?.pricing_type || null,
          pricing_basis: priceBasis?.label || null,
          unit: priceBasis?.unit || null,
          inspection_fee: null,
          inspection_fee_note: null,
          additional_charges: null
        },
        feedback: {
          rating: reviewStats?.average ?? provider.rating_average ?? 0,
          reviews: reviewStats?.count ?? provider.rating_count ?? 0,
          repeat_hire_rate: bookingStats?.customers ? Math.round((bookingStats.repeat_customers / bookingStats.customers) * 100) : null,
          completed_jobs: bookingStats?.completed_jobs ?? 0,
          recent_reviews: (reviewStats?.recent || []).map((review) => ({
            customer: feedback.customersById.get(String(review.customer_id)) || "Verified customer",
            rating: review.rating,
            text: review.text || null,
            submitted_at: review.submitted_at
          }))
        },
        availability: {
          ...availabilityFor(slot),
          next_slot: slot,
          emergency_callouts: { supported: null, note: null }
        }
      };
    });

    return {
      max_compare: MAX_COMPARE,
      providers: compared,
      missing_ids: ids.filter((id) => !providerById.has(id))
    };
  }

  return { compareProviders };
}

const providerCompareService = createProviderCompareService();
module.exports = { MAX_COMPARE, createProviderCompareService, providerCompareService };
