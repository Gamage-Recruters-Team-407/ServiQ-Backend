
const Provider = require("../models/Provider");

const calculateAge = (dateOfBirth) => {
  if (!dateOfBirth) return null;

  const birthDate = new Date(dateOfBirth);

  if (Number.isNaN(birthDate.getTime())) return null;

  const today = new Date();

  let age = today.getFullYear() - birthDate.getFullYear();

  const monthDifference = today.getMonth() - birthDate.getMonth();

  if (
    monthDifference < 0 ||
    (monthDifference === 0 && today.getDate() < birthDate.getDate())
  ) {
    age--;
  }

  return age >= 0 ? age : null;
};

const getCustomerProviderList = async () => {

  // Get approved and active providers
  const providers = await Provider.find({
     account_status: "Active",
     verification_status: "Verified",
     profile_completed: true
  })
    .populate({
      path: "user_id",
      select: "first_name last_name profile_image date_of_birth account_status phone_number"
    })
    .populate({
      path: "service_category_ids",
      select: "name slug"
    })
    .sort({
      rating_average: -1,
      rating_count: -1
    })
    .lean();

  // Format provider information for customers
  const providerList = providers
    .filter((provider) => {
      return (
        provider.user_id &&
        provider.user_id.account_status !== "INACTIVE"
      );
    })
    .map((provider) => {

      const user = provider.user_id;

      const businessName =
        provider.business_information?.business_name;

      const fullName = [
        user.first_name,
        user.last_name
      ]
        .filter(Boolean)
        .join(" ");

      return {
        provider_id: provider._id,

        user_id: user._id,

        name: businessName || fullName || "Unknown Provider",

        profile_image: user.profile_image || null,

        phone_number: user.phone_number || null,

        age: calculateAge(user.date_of_birth),

        provider_type: provider.provider_type,

        experience: {
          years: provider.experience?.years_of_experience || 0,

          qualifications:
            provider.experience?.qualifications || [],

          skills:
            provider.experience?.skills || [],

          bio: provider.experience?.bio || ""
        },

        service_categories:
          (provider.service_category_ids || [])
            .filter(Boolean)
            .map((category) => ({
              id: category._id,
              name: category.name,
              slug: category.slug
            })),

        coverage_areas: {
          cities: provider.coverage_area?.cities || [],

          regions: provider.coverage_area?.regions || [],

          areas: provider.coverage_area?.areas || [],

          radius_km: provider.coverage_area?.radius_km || 25
        },

        rating_average: provider.rating_average || 0,

        rating_count: provider.rating_count || 0
      };
    });

  return providerList;
};

module.exports = {
  getCustomerProviderList
};
