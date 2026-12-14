const mongoose = require("mongoose");
const ServiceCategory = require("../models/ServiceCategory");
const Service = require("../models/Service");
const Provider = require("../models/Provider");
const User = require("../models/User");
const {
  CATEGORY_STATUSES,
  SERVICE_STATUSES,
  PROVIDER_TYPES,
  PROVIDER_ACCOUNT_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  USER_STATUSES
} = require("../constants/enums");
const { AppError } = require("../utils/authUtils");

const MAX_LIMIT = 100;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parsePage(value) {
  const page = value === undefined ? 1 : Number(value);
  if (!Number.isInteger(page) || page < 1) {
    throw new AppError("Page must be a positive whole number.", 400, "VALIDATION_ERROR");
  }
  return page;
}

function parseLimit(value) {
  const limit = value === undefined ? 20 : Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new AppError(`Limit must be between 1 and ${MAX_LIMIT}.`, 400, "VALIDATION_ERROR");
  }
  return limit;
}

function validateId(id, label) {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(`Invalid ${label}.`, 400, "INVALID_IDENTIFIER");
  }
}

function parsePrice(value, field) {
  if (value === undefined || (typeof value === "string" && !value.trim())) return undefined;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new AppError(`${field} must be a non-negative number.`, 400, "VALIDATION_ERROR");
  }
  const amount = Number(typeof value === "string" ? value.trim() : value);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new AppError(`${field} must be a non-negative number.`, 400, "VALIDATION_ERROR");
  }
  return amount;
}

function parseQueryText(value, field, maxLength = 100) {
  if (value === undefined) return "";
  if (typeof value !== "string") {
    throw new AppError(`${field} must be a string.`, 400, "VALIDATION_ERROR");
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new AppError(`${field} must not exceed ${maxLength} characters.`, 400, "VALIDATION_ERROR");
  }
  return text;
}

function parseRating(value) {
  if (value === undefined || (typeof value === "string" && !value.trim())) return undefined;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new AppError("min_rating must be a number between 0 and 5.", 400, "VALIDATION_ERROR");
  }
  const rating = Number(typeof value === "string" ? value.trim() : value);
  if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
    throw new AppError("min_rating must be a number between 0 and 5.", 400, "VALIDATION_ERROR");
  }
  return rating;
}

function includesText(value, search) {
  return String(value || "").toLowerCase().includes(search);
}

function getProviderLocationValues(provider) {
  return [
    ...(provider.coverage_area?.cities || []),
    ...(provider.coverage_area?.regions || []),
    ...(provider.coverage_area?.areas || [])
  ];
}

function getServiceLocationValues(service) {
  return [
    service.coverage?.coverage_area,
    ...(service.coverage?.supported_locations || [])
  ].filter(Boolean);
}

function sortDiscoveredProviders(entries, sort, currency) {
  const experience = (entry) => entry.provider.years_of_experience ?? 0;
  const rating = (entry) => entry.provider.rating_average ?? 0;
  const ratingCount = (entry) => entry.provider.rating_count ?? 0;
  const lowestPrice = (entry) => {
    const prices = entry.services
      .filter((service) => !currency || service.price?.currency === currency)
      .map((service) => service.price?.amount)
      .filter((amount) => typeof amount === "number");
    return prices.length ? Math.min(...prices) : Number.MAX_SAFE_INTEGER;
  };
  const id = (entry) => entry.provider.id;

  return entries.sort((first, second) => {
    if (sort === "highest_rated") {
      return rating(second) - rating(first) ||
        ratingCount(second) - ratingCount(first) ||
        id(first).localeCompare(id(second));
    }
    if (sort === "lowest_price") {
      return lowestPrice(first) - lowestPrice(second) ||
        rating(second) - rating(first) ||
        id(first).localeCompare(id(second));
    }
    if (sort === "experience") {
      return experience(second) - experience(first) ||
        rating(second) - rating(first) ||
        id(first).localeCompare(id(second));
    }
    return ratingCount(second) - ratingCount(first) ||
      rating(second) - rating(first) ||
      experience(second) - experience(first) ||
      id(first).localeCompare(id(second));
  });
}

function toServiceView(service, category = null) {
  return {
    id: String(service._id),
    name: service.name,
    description: service.description,
    price: service.price,
    coverage: service.coverage || {},
    duration_minutes: service.duration_minutes,
    images: service.images || [],
    category: category ? {
      id: String(category._id),
      name: category.name,
      slug: category.slug,
      icon_url: category.icon_url || null,
      image_url: category.image_url || null
    } : null
  };
}

function createDiscoveryService({
  ServiceCategoryModel = ServiceCategory,
  ServiceModel = Service,
  ProviderModel = Provider,
  UserModel = User
} = {}) {
  async function getCategories(query = {}) {
    const filter = { status: CATEGORY_STATUSES.ACTIVE };
    if (query.q) {
      const matcher = new RegExp(escapeRegex(String(query.q).trim()), "i");
      filter.$or = [{ name: matcher }, { slug: matcher }, { description: matcher }];
    }

    const categories = await ServiceCategoryModel.find(filter)
      .select("_id name slug description icon_url image_url")
      .sort({ name: 1 })
      .lean();
    return categories.map((category) => ({
      id: String(category._id),
      name: category.name,
      slug: category.slug,
      description: category.description || null,
      icon_url: category.icon_url || null,
      image_url: category.image_url || null
    }));
  }

  async function listServices(query = {}) {
    const page = parsePage(query.page);
    const limit = parseLimit(query.limit);
    const filter = { status: SERVICE_STATUSES.ACTIVE };

    if (query.category_id) {
      validateId(query.category_id, "category id");
      filter.category_id = query.category_id;
    }
    if (query.q) {
      const matcher = new RegExp(escapeRegex(String(query.q).trim()), "i");
      filter.$or = [{ name: matcher }, { description: matcher }];
    }
    if (query.location) {
      const matcher = new RegExp(escapeRegex(String(query.location).trim()), "i");
      filter.$and = [{
        $or: [
          { "coverage.coverage_area": matcher },
          { "coverage.supported_locations": matcher }
        ]
      }];
    }

    const min = parsePrice(query.price_min, "price_min");
    const max = parsePrice(query.price_max, "price_max");
    if (min !== undefined || max !== undefined) {
      if (!query.currency || !/^[A-Za-z]{3}$/.test(query.currency)) {
        throw new AppError("A three-letter currency is required for price filtering.", 400, "VALIDATION_ERROR");
      }
      if (min !== undefined && max !== undefined && min > max) {
        throw new AppError("price_min must not exceed price_max.", 400, "VALIDATION_ERROR");
      }
      filter["price.amount"] = {};
      if (min !== undefined) filter["price.amount"].$gte = min;
      if (max !== undefined) filter["price.amount"].$lte = max;
      filter["price.currency"] = String(query.currency).toUpperCase();
    }

    const activeCategories = await ServiceCategoryModel.find({ status: CATEGORY_STATUSES.ACTIVE })
      .select("_id name slug icon_url image_url")
      .lean();
    const activeProviders = await ProviderModel.find({
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
    })
      .select("_id user_id")
      .lean();

    const categoryIds = activeCategories.map((category) => category._id);
    const activeUsers = activeProviders.length
      ? await UserModel.find({
          _id: { $in: activeProviders.map((provider) => provider.user_id).filter(Boolean) },
          account_status: USER_STATUSES.ACTIVE
        })
          .select("_id")
          .lean()
      : [];
    const activeUserIds = new Set(activeUsers.map((user) => String(user._id)));
    const providerIds = activeProviders
      .filter((provider) => activeUserIds.has(String(provider.user_id)))
      .map((provider) => provider._id);
    if (!categoryIds.length || !providerIds.length) {
      return { items: [], pagination: { page, limit, total: 0, total_pages: 0 } };
    }
    filter.category_id = filter.category_id
      ? filter.category_id
      : { $in: categoryIds };
    if (filter.category_id && !Array.isArray(filter.category_id.$in)) {
      if (!categoryIds.some((id) => String(id) === String(filter.category_id))) {
        return { items: [], pagination: { page, limit, total: 0, total_pages: 0 } };
      }
    }
    filter.provider_id = { $in: providerIds };

    const sort = query.sort === "price_asc"
      ? { "price.amount": 1 }
      : query.sort === "price_desc"
        ? { "price.amount": -1 }
        : { created_at: -1 };

    const [services, total] = await Promise.all([
      ServiceModel.find(filter)
        .select("_id name description price coverage duration_minutes images category_id created_at")
        .sort(sort)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      ServiceModel.countDocuments(filter)
    ]);
    const categoryById = new Map(activeCategories.map((category) => [String(category._id), category]));

    return {
      items: services.map((service) => toServiceView(service, categoryById.get(String(service.category_id)))),
      pagination: { page, limit, total, total_pages: total ? Math.ceil(total / limit) : 0 }
    };
  }

  async function getServiceById(id) {
    validateId(id, "service id");
    const service = await ServiceModel.findOne({
      _id: id,
      status: SERVICE_STATUSES.ACTIVE
    })
      .select("_id provider_id category_id name description price coverage duration_minutes images created_at")
      .lean();
    if (!service) return null;

    const [provider, category] = await Promise.all([
      ProviderModel.findOne({
        _id: service.provider_id,
        account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
        verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
      })
        .select("_id user_id provider_type business_information")
        .lean(),
      ServiceCategoryModel.findOne({
        _id: service.category_id,
        status: CATEGORY_STATUSES.ACTIVE
      })
        .select("_id name slug icon_url image_url")
        .lean()
    ]);
    if (!provider || !category) return null;

    const user = await UserModel.findOne({
      _id: provider.user_id,
      account_status: USER_STATUSES.ACTIVE
    })
      .select("_id first_name last_name profile_image")
      .lean();
    if (!user) return null;

    return {
      ...toServiceView(service, category),
      provider: {
        id: String(provider._id),
        name: provider.business_information?.business_name ||
          [user.first_name, user.last_name].filter(Boolean).join(" ") || "Provider",
        profile_image: user.profile_image || null,
        provider_type: provider.provider_type,
        verified: true
      }
    };
  }

  async function discoverProviders(query = {}) {
    const serviceId = parseQueryText(query.service_id, "service_id", 64);
    const categoryId = parseQueryText(query.category_id, "category_id", 64);
    if (!serviceId && !categoryId) {
      throw new AppError("service_id or category_id is required.", 400, "VALIDATION_ERROR");
    }
    if (serviceId) validateId(serviceId, "service id");
    if (categoryId) {
      validateId(categoryId, "category id");
      const category = await ServiceCategoryModel.findOne({
        _id: categoryId,
        status: CATEGORY_STATUSES.ACTIVE
      })
        .select("_id")
        .lean();
      if (!category) return [];
    }

    const search = parseQueryText(query.q, "q").toLowerCase();
    const providerType = parseQueryText(query.provider_type, "provider_type", 30);
    if (providerType && !Object.values(PROVIDER_TYPES).includes(providerType)) {
      throw new AppError("provider_type must be Individual or Business.", 400, "VALIDATION_ERROR");
    }
    const location = parseQueryText(query.location, "location").toLowerCase();
    const minPrice = parsePrice(query.price_min, "price_min");
    const maxPrice = parsePrice(query.price_max, "price_max");
    if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
      throw new AppError("price_min must not exceed price_max.", 400, "VALIDATION_ERROR");
    }
    const minRating = parseRating(query.min_rating);
    const currencyValue = parseQueryText(query.currency, "currency", 3);
    if (currencyValue && !/^[A-Za-z]{3}$/.test(currencyValue)) {
      throw new AppError("currency must be a three-letter currency code.", 400, "VALIDATION_ERROR");
    }
    const currency = currencyValue.toUpperCase();
    const requestedSort = parseQueryText(query.sort, "sort", 30) || "recommended";
    const sort = requestedSort === "price" ? "lowest_price" : requestedSort;
    if (!["recommended", "highest_rated", "lowest_price", "experience"].includes(sort)) {
      throw new AppError("sort must be recommended, highest_rated, lowest_price, or experience.", 400, "VALIDATION_ERROR");
    }
    if ((minPrice !== undefined || maxPrice !== undefined || sort === "lowest_price") && !currency) {
      throw new AppError("currency is required for price filtering or sorting.", 400, "VALIDATION_ERROR");
    }

    const serviceFilter = { status: SERVICE_STATUSES.ACTIVE };
    if (serviceId) serviceFilter._id = serviceId;
    if (categoryId) serviceFilter.category_id = categoryId;
    if (minPrice !== undefined || maxPrice !== undefined || sort === "lowest_price") {
      serviceFilter["price.currency"] = currency;
      if (minPrice !== undefined || maxPrice !== undefined) {
        serviceFilter["price.amount"] = {};
        if (minPrice !== undefined) serviceFilter["price.amount"].$gte = minPrice;
        if (maxPrice !== undefined) serviceFilter["price.amount"].$lte = maxPrice;
      }
    }
    const services = await ServiceModel.find(serviceFilter)
      .select("_id provider_id category_id name description price coverage duration_minutes images")
      .lean();
    if (!services.length) return [];

    const providerIds = [...new Set(services.map((service) => String(service.provider_id)))];
    const providerFilter = {
      _id: { $in: providerIds },
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
    };
    if (providerType) providerFilter.provider_type = providerType;
    if (minRating !== undefined) providerFilter.rating_average = { $gte: minRating };
    const providers = await ProviderModel.find(providerFilter)
      .select("_id user_id provider_type business_information experience coverage_area rating_average rating_count")
      .lean();
    const users = providers.length
      ? await UserModel.find({
          _id: { $in: providers.map((provider) => provider.user_id) },
          account_status: USER_STATUSES.ACTIVE
        })
          .select("_id first_name last_name")
          .lean()
      : [];
    const userById = new Map(users.map((user) => [String(user._id), user]));
    const servicesByProvider = new Map();
    for (const service of services) {
      const key = String(service.provider_id);
      if (!servicesByProvider.has(key)) servicesByProvider.set(key, []);
      servicesByProvider.get(key).push(service);
    }

    const results = providers
      .filter((provider) => userById.has(String(provider.user_id)))
      .map((provider) => {
        const user = userById.get(String(provider.user_id));
        const providerName = provider.business_information?.business_name ||
          [user.first_name, user.last_name].filter(Boolean).join(" ") || "Provider";
        const providerLocationMatches = location &&
          getProviderLocationValues(provider).some((value) => includesText(value, location));
        const providerNameMatches = search && includesText(providerName, search);
        const matchingServices = (servicesByProvider.get(String(provider._id)) || [])
          .filter((service) => {
            const serviceSearchMatches = !search || includesText(service.name, search);
            const serviceLocationMatches = !location ||
              getServiceLocationValues(service).some((value) => includesText(value, location));
            return (providerNameMatches || serviceSearchMatches) &&
              (providerLocationMatches || serviceLocationMatches);
          });
        if (!matchingServices.length) return null;

        return {
          provider: {
            id: String(provider._id),
            name: providerName,
            provider_type: provider.provider_type,
            years_of_experience: provider.experience?.years_of_experience ?? null,
            rating_average: provider.rating_average ?? 0,
            rating_count: provider.rating_count ?? 0,
            coverage_area: {
              cities: provider.coverage_area?.cities || [],
              regions: provider.coverage_area?.regions || [],
              areas: provider.coverage_area?.areas || []
            },
            verified: true
          },
          services: matchingServices.map((service) => ({
            id: String(service._id),
            name: service.name,
            description: service.description,
            price: service.price,
            coverage: service.coverage || {},
            duration_minutes: service.duration_minutes,
            images: service.images || [],
            category_id: String(service.category_id)
          }))
        };
      });
    return sortDiscoveredProviders(results.filter(Boolean), sort, currency);
  }

  return { getCategories, listServices, getServiceById, discoverProviders };
}

const discoveryService = createDiscoveryService();
module.exports = { createDiscoveryService, discoveryService };
