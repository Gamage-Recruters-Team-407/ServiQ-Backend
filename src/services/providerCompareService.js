const mongoose = require("mongoose");
const User = require("../models/User");
const Provider = require("../models/Provider");
const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const ProviderSchedule = require("../models/ProviderSchedule");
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
// ProviderSchedule only stores blocked periods, so open slots are searched inside these hours.
const WORK_DAY = { start: "08:00", end: "18:00" };
const SLOT_SEARCH_DAYS = 14;
const SLOT_STEP_MINUTES = 30;
// Schedule dates are Sri Lanka calendar dates (YYYY-MM-DD).
const LOCAL_OFFSET_MINUTES = 330;
const RECENT_REVIEWS_LIMIT = 3;
const DEFAULT_DURATION_MINUTES = 60;

const PRICING_BASIS = {
  [PRICING_TYPES.FIXED]: { label: "Fixed rate per task", unit: "task" },
  [PRICING_TYPES.HOURLY]: { label: "Hourly rate", unit: "hour" },
  [PRICING_TYPES.QUOTE]: { label: "Quote after inspection", unit: "quote" }
};

const toMinutes = (hhmm) => {
  const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ""));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

const toTime = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

function addDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function localClock(now) {
  const shifted = new Date(now.getTime() + LOCAL_OFFSET_MINUTES * 60000);
  return {
    date: shifted.toISOString().slice(0, 10),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
  };
}

// First gap of `durationMinutes` inside working hours that no blocked schedule covers.
function nextOpenSlot(blocks = [], { now = new Date(), durationMinutes = DEFAULT_DURATION_MINUTES, days = SLOT_SEARCH_DAYS } = {}) {
  const today = localClock(now);
  const dayStart = toMinutes(WORK_DAY.start);
  const dayEnd = toMinutes(WORK_DAY.end);
  const duration = Math.max(Number(durationMinutes) || DEFAULT_DURATION_MINUTES, SLOT_STEP_MINUTES);

  for (let offset = 0; offset < days; offset += 1) {
    const date = addDays(today.date, offset);
    const dayBlocks = blocks.filter((block) => block.date === date);
    if (dayBlocks.some((block) => block.fullDay)) continue;

    let cursor = dayStart;
    if (offset === 0) {
      const roundedNow = Math.ceil(today.minutes / SLOT_STEP_MINUTES) * SLOT_STEP_MINUTES;
      cursor = Math.max(cursor, roundedNow);
    }

    const busy = dayBlocks
      .map((block) => [toMinutes(block.startTime), toMinutes(block.endTime)])
      .filter(([start, end]) => start !== null && end !== null && end > start)
      .sort((a, b) => a[0] - b[0]);

    for (const [start, end] of busy) {
      if (end <= cursor) continue;
      if (start - cursor >= duration) break;
      cursor = Math.max(cursor, end);
    }

    if (dayEnd - cursor >= duration) {
      const time = toTime(cursor);
      return { date, time, starts_at: `${date}T${time}:00+05:30`, days_from_today: offset };
    }
  }

  return null;
}

function availabilityFor(slot) {
  if (!slot) {
    return { status: "unavailable", label: `No open slots in the next ${SLOT_SEARCH_DAYS} days` };
  }
  if (slot.days_from_today === 0) return { status: "available_today", label: "Available today" };
  if (slot.days_from_today === 1) return { status: "available_tomorrow", label: "Available tomorrow" };
  return { status: "limited", label: `Limited (in ${slot.days_from_today} days)` };
}

const shortName = (first, last) => {
  const firstName = String(first || "").trim();
  const initial = String(last || "").trim().charAt(0);
  if (!firstName) return "Verified customer";
  return initial ? `${firstName} ${initial.toUpperCase()}.` : firstName;
};

const groupBy = (rows, keyOf) => {
  const map = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
};

function parseIds(rawIds = []) {
  const ids = [...new Set(rawIds.map((id) => String(id || "").trim()).filter(Boolean))];

  if (!ids.length) {
    throw new AppError("Provide at least one provider id in ?ids=", 400, "VALIDATION_ERROR");
  }
  if (ids.length > MAX_COMPARE) {
    throw new AppError(`You can compare up to ${MAX_COMPARE} providers.`, 400, "VALIDATION_ERROR");
  }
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
  ProviderScheduleModel = ProviderSchedule,
  ReviewModel = Review,
  BookingModel = Booking,
  CustomerModel = Customer,
  clock = () => new Date()
} = {}) {
  async function loadReviewStats(providerIds) {
    const rows = await ReviewModel.aggregate([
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
      { $project: { count: 1, average: 1, recent: { $slice: ["$recent", RECENT_REVIEWS_LIMIT] } } }
    ]);

    const customerIds = [...new Set(rows.flatMap((row) => row.recent.map((r) => String(r.customer_id))))];
    const customers = customerIds.length
      ? await CustomerModel.find({ _id: { $in: customerIds } }).select("user_id profile_details").lean()
      : [];
    const customerUsers = customers.length
      ? await UserModel.find({ _id: { $in: customers.map((c) => c.user_id) } }).select("first_name last_name").lean()
      : [];

    const userById = new Map(customerUsers.map((u) => [String(u._id), u]));
    const nameByCustomerId = new Map(
      customers.map((c) => {
        const user = userById.get(String(c.user_id));
        const details = c.profile_details || {};
        return [String(c._id), shortName(user?.first_name || details.first_name, user?.last_name || details.last_name)];
      })
    );

    return new Map(
      rows.map((row) => [
        String(row._id),
        {
          count: row.count,
          average: row.average,
          recent: row.recent.map((review) => ({
            customer: nameByCustomerId.get(String(review.customer_id)) || "Verified customer",
            rating: review.rating,
            text: review.text || null,
            submitted_at: review.submitted_at
          }))
        }
      ])
    );
  }

  async function loadRepeatHireStats(providerIds) {
    const rows = await BookingModel.aggregate([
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
    ]);

    return new Map(
      rows.map((row) => [
        String(row._id),
        {
          completed_jobs: row.completed_jobs,
          repeat_hire_rate: row.customers ? Math.round((row.repeat_customers / row.customers) * 100) : null
        }
      ])
    );
  }

  async function compareProviders(rawIds = []) {
    const ids = parseIds(rawIds);

    const providers = await ProviderModel.find({
      _id: { $in: ids },
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
    }).lean();

    const providerById = new Map(providers.map((p) => [String(p._id), p]));
    const ordered = ids.map((id) => providerById.get(id)).filter(Boolean);
    if (!ordered.length) {
      throw new AppError("No eligible providers found for comparison.", 404, "PROVIDER_NOT_FOUND");
    }

    const providerIds = ordered.map((p) => p._id);
    const userIds = ordered.map((p) => p.user_id);
    const categoryIds = [...new Set(ordered.flatMap((p) => (p.service_category_ids || []).map(String)))];
    const today = localClock(clock()).date;

    const [users, services, schedules, reviewStats, repeatStats] = await Promise.all([
      UserModel.find({ _id: { $in: userIds } }).select("first_name last_name profile_image").lean(),
      ServiceModel.find({ provider_id: { $in: providerIds }, status: SERVICE_STATUSES.ACTIVE })
        .sort({ "price.amount": 1 })
        .lean(),
      ProviderScheduleModel.find({
        provider: { $in: userIds },
        date: { $gte: today, $lte: addDays(today, SLOT_SEARCH_DAYS - 1) }
      })
        .select("provider date fullDay startTime endTime")
        .lean(),
      loadReviewStats(providerIds),
      loadRepeatHireStats(providerIds)
    ]);

    const allCategoryIds = [...new Set([...categoryIds, ...services.map((s) => String(s.category_id))])];
    const categories = allCategoryIds.length
      ? await ServiceCategoryModel.find({ _id: { $in: allCategoryIds } }).select("name").lean()
      : [];

    const userById = new Map(users.map((u) => [String(u._id), u]));
    const categoryName = new Map(categories.map((c) => [String(c._id), c.name]));
    const servicesByProvider = groupBy(services, (s) => String(s.provider_id));
    const schedulesByUser = groupBy(schedules, (s) => String(s.provider));

    const compared = ordered.map((provider) => {
      const id = String(provider._id);
      const user = userById.get(String(provider.user_id));
      const bi = provider.business_information || {};
      const exp = provider.experience || {};
      const ca = provider.coverage_area || {};
      const isBusiness = provider.provider_type === PROVIDER_TYPES.BUSINESS;
      const providerServices = servicesByProvider.get(id) || [];
      const cheapest = providerServices[0] || null;
      const basis = cheapest ? PRICING_BASIS[cheapest.price?.pricing_type] || PRICING_BASIS[PRICING_TYPES.FIXED] : null;
      const providerCategories = (provider.service_category_ids || [])
        .map((categoryId) => categoryName.get(String(categoryId)))
        .filter(Boolean);
      const primaryCategory =
        (cheapest && categoryName.get(String(cheapest.category_id))) || providerCategories[0] || null;
      const documentTypes = [
        ...new Set((provider.verification_documents || []).map((d) => d.document_type).filter(Boolean))
      ];
      const stats = reviewStats.get(id);
      const repeat = repeatStats.get(id);
      const slot = nextOpenSlot(schedulesByUser.get(String(provider.user_id)) || [], {
        now: clock(),
        durationMinutes: cheapest?.duration_minutes
      });

      return {
        id,
        user_id: String(provider.user_id),
        name:
          isBusiness && bi.business_name
            ? bi.business_name
            : `${user?.first_name || ""} ${user?.last_name || ""}`.trim() || "Provider",
        profile_image: user?.profile_image || null,
        provider_type: provider.provider_type,
        category: primaryCategory,
        categories: providerCategories,
        city: (ca.cities || [])[0] || null,
        service_area: {
          cities: ca.cities || [],
          regions: ca.regions || [],
          areas: ca.areas || [],
          radius_km: ca.radius_km ?? null
        },
        years: exp.years_of_experience ?? 0,
        bio: exp.bio || null,
        skills: exp.skills || [],
        verified: provider.verification_status === PROVIDER_VERIFICATION_STATUSES.VERIFIED,
        verification_documents: documentTypes,
        services_offered: [...new Set(providerServices.map((s) => s.name))],
        service: cheapest
          ? {
              id: String(cheapest._id),
              name: cheapest.name,
              duration_minutes: cheapest.duration_minutes ?? DEFAULT_DURATION_MINUTES
            }
          : null,
        pricing: {
          starting_price: cheapest?.price?.amount ?? null,
          currency: cheapest?.price?.currency || "LKR",
          pricing_type: cheapest?.price?.pricing_type || null,
          pricing_basis: basis?.label || null,
          unit: basis?.unit || null,
          inspection_fee: cheapest?.fees?.inspection_fee ?? null,
          inspection_fee_note: cheapest?.fees?.inspection_fee_note || null,
          additional_charges: cheapest?.fees?.additional_charges || null
        },
        feedback: {
          rating: stats ? Math.round(stats.average * 10) / 10 : provider.rating_average ?? 0,
          reviews: stats ? stats.count : provider.rating_count ?? 0,
          repeat_hire_rate: repeat?.repeat_hire_rate ?? null,
          completed_jobs: repeat?.completed_jobs ?? 0,
          recent_reviews: stats?.recent || []
        },
        availability: {
          ...availabilityFor(slot),
          next_slot: slot,
          emergency_callouts: {
            supported: cheapest?.emergency_callouts?.supported ?? null,
            note: cheapest?.emergency_callouts?.note || null
          }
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

module.exports = {
  MAX_COMPARE,
  WORK_DAY,
  createProviderCompareService,
  providerCompareService,
  nextOpenSlot,
  availabilityFor
};
