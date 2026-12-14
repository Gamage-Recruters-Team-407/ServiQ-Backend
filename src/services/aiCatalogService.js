const Service = require("../models/Service");
const Provider = require("../models/Provider");
const ServiceCategory = require("../models/ServiceCategory");
const {
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../constants/enums");

/**
 * Formats a provider display name from populated Provider/User fields without exposing PII.
 */
function formatProviderDisplayName(provider) {
  if (!provider) return "ServiQ Provider";
  if (provider.business_information?.business_name) {
    return provider.business_information.business_name;
  }
  const user = provider.user_id;
  if (user && (user.first_name || user.last_name)) {
    return `${user.first_name || ""} ${user.last_name || ""}`.trim();
  }
  return "ServiQ Provider";
}

/**
 * Maps a populated Service + Provider + Category document into a normalized candidate object
 * for the Dev 19 scoring engine (strictly omitting private PII such as email/phone).
 */
function mapServiceToCandidate(service, provider, category) {
  return {
    serviceId: String(service._id),
    providerId: String(provider._id),
    providerName: formatProviderDisplayName(provider),
    providerType: provider.provider_type || "Individual",
    serviceName: service.name,
    serviceDescription: service.description,
    categoryId: category?._id ? String(category._id) : String(service.category_id || ""),
    categoryName: category?.name || service.category_name || "",
    priceAmount: Number(service.price?.amount ?? 0),
    currency: service.price?.currency || "LKR",
    pricingType: service.price?.pricing_type || "Fixed",
    durationMinutes: Number(service.duration_minutes ?? 60),
    skills: Array.isArray(provider.experience?.skills) ? provider.experience.skills : [],
    yearsOfExperience: Number(provider.experience?.years_of_experience ?? 0),
    cities: Array.isArray(provider.coverage_area?.cities) ? provider.coverage_area.cities : [],
    regions: Array.isArray(provider.coverage_area?.regions) ? provider.coverage_area.regions : [],
    supportedLocations: Array.isArray(service.coverage?.supported_locations)
      ? service.coverage.supported_locations
      : [],
    ratingAverage: Number(provider.rating_average ?? 0),
    ratingCount: Number(provider.rating_count ?? 0),
    verificationStatus: provider.verification_status,
    accountStatus: provider.account_status
  };
}

/**
 * Creates a read-only catalog reader that fetches active services and providers
 * without modifying any other module's collections.
 */
function createAICatalogService({
  serviceModel = Service,
  providerModel = Provider,
  categoryModel = ServiceCategory
} = {}) {
  async function fetchActiveCategories() {
    const query = categoryModel.find({ status: CATEGORY_STATUSES.ACTIVE });
    const docs = typeof query.lean === "function" ? await query.lean() : await query;
    return Array.isArray(docs) ? docs : [];
  }

  async function fetchActiveCandidates({ maxFetch = 100 } = {}) {
    const categories = await fetchActiveCategories();
    const categoryById = new Map(categories.map((c) => [String(c._id), c]));

    let serviceQuery = serviceModel.find({ status: SERVICE_STATUSES.ACTIVE });
    if (typeof serviceQuery.limit === "function") {
      serviceQuery = serviceQuery.limit(maxFetch);
    }
    const services =
      typeof serviceQuery.lean === "function" ? await serviceQuery.lean() : await serviceQuery;

    if (!Array.isArray(services) || services.length === 0) {
      return [];
    }

    const providerIds = Array.from(
      new Set(
        services
          .map((s) => (s.provider_id && s.provider_id._id ? s.provider_id._id : s.provider_id))
          .filter(Boolean)
          .map(String)
      )
    );

    let providerQuery = providerModel.find({
      _id: { $in: providerIds },
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE
    });
    if (typeof providerQuery.populate === "function") {
      providerQuery = providerQuery.populate("user_id", "first_name last_name");
    }
    const providers =
      typeof providerQuery.lean === "function" ? await providerQuery.lean() : await providerQuery;

    const providerById = new Map(
      (Array.isArray(providers) ? providers : []).map((p) => [String(p._id), p])
    );

    const candidates = [];
    for (const service of services) {
      const pid = String(
        service.provider_id && service.provider_id._id ? service.provider_id._id : service.provider_id
      );
      const provider = providerById.get(pid);
      if (!provider || provider.account_status !== PROVIDER_ACCOUNT_STATUSES.ACTIVE) {
        continue;
      }

      const cid = String(
        service.category_id && service.category_id._id ? service.category_id._id : service.category_id
      );
      const category = categoryById.get(cid) || null;
      if (category && category.status && category.status !== CATEGORY_STATUSES.ACTIVE) {
        continue;
      }

      candidates.push(mapServiceToCandidate(service, provider, category));
    }

    return candidates;
  }

  return {
    fetchActiveCategories,
    fetchActiveCandidates
  };
}

const aiCatalogService = createAICatalogService();

module.exports = {
  aiCatalogService,
  createAICatalogService,
  mapServiceToCandidate,
  formatProviderDisplayName
};
