const User = require("../models/User");
const Provider = require("../models/Provider");
const Service = require("../models/Service");
const ServiceCategory = require("../models/ServiceCategory");
const {
  PROVIDER_ACCOUNT_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  SERVICE_STATUSES,
  CATEGORY_STATUSES
} = require("../constants/enums");

function createPublicProviderService({
  UserModel = User,
  ProviderModel = Provider,
  ServiceModel = Service,
  ServiceCategoryModel = ServiceCategory
} = {}) {
  async function getCustomerProviderList() {
    const providers = await ProviderModel.find({
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED
    })
      .select("_id user_id provider_type experience coverage_area business_information verification_documents rating_average rating_count")
      .lean();

    if (!providers.length) return [];

    const providerIds = providers.map((provider) => provider._id);
    const userIds = providers.map((provider) => provider.user_id).filter(Boolean);
    const [users, services] = await Promise.all([
      UserModel.find({ _id: { $in: userIds }, account_status: "Active" })
        .select("_id first_name last_name phone_number profile_image")
        .lean(),
      ServiceModel.find({
        provider_id: { $in: providerIds },
        status: SERVICE_STATUSES.ACTIVE
      })
        .select("_id provider_id category_id")
        .lean()
    ]);

    const serviceCategoryIds = [...new Set(services.map((service) => String(service.category_id)))];
    const categories = serviceCategoryIds.length
      ? await ServiceCategoryModel.find({
          _id: { $in: serviceCategoryIds },
          status: CATEGORY_STATUSES.ACTIVE
        })
          .select("_id name slug")
          .lean()
      : [];

    const userById = new Map(users.map((user) => [String(user._id), user]));
    const categoryById = new Map(categories.map((category) => [String(category._id), category]));
    const servicesByProvider = new Map();
    for (const service of services) {
      const key = String(service.provider_id);
      if (!servicesByProvider.has(key)) servicesByProvider.set(key, []);
      servicesByProvider.get(key).push(service);
    }

    return providers
      .filter((provider) => userById.has(String(provider.user_id)) && (servicesByProvider.get(String(provider._id)) || []).length > 0)
      .map((provider) => {
        const user = userById.get(String(provider.user_id));
        const businessName = provider.business_information?.business_name;
        const serviceCategories = [
          ...new Map(
            (servicesByProvider.get(String(provider._id)) || [])
              .map((service) => categoryById.get(String(service.category_id)))
              .filter(Boolean)
              .map((category) => [String(category._id), category])
          ).values()
        ];

        return {
          provider_id: String(provider._id),
          user_id: String(provider.user_id),
          name: businessName || [user.first_name, user.last_name].filter(Boolean).join(" ") || "Provider",
          profile_image: user.profile_image || null,
          phone_number: user.phone_number || null,
          provider_type: provider.provider_type,
          experience: {
            years: provider.experience?.years_of_experience ?? 0,
            qualifications: provider.experience?.qualifications || [],
            skills: provider.experience?.skills || [],
            bio: provider.experience?.bio || ""
          },
          service_categories: serviceCategories.map((category) => ({
            id: String(category._id),
            name: category.name,
            slug: category.slug
          })),
          coverage_areas: {
            cities: provider.coverage_area?.cities || [],
            regions: provider.coverage_area?.regions || [],
            areas: provider.coverage_area?.areas || [],
            radius_km: provider.coverage_area?.radius_km ?? 25
          },
          rating_average: provider.rating_average ?? 0,
          rating_count: provider.rating_count ?? 0
        };
      })
      .sort((a, b) => b.rating_average - a.rating_average || b.rating_count - a.rating_count);
  }

  return { getCustomerProviderList };
}

const publicProviderService = createPublicProviderService();
module.exports = { createPublicProviderService, publicProviderService };
