const { z } = require("zod");
const { PROVIDER_TYPES } = require("../constants/enums");

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid service category");

// All fields optional so the same schema serves Step 1 and Edit Profile (partial updates).
// Cross-field rules (Business needs name + registration number) are checked in the service.
const updateProviderProfileSchema = z.object({
  provider_type: z.enum(Object.values(PROVIDER_TYPES)).optional(),
  business_name: z.string().trim().max(120, "Business name is too long").optional(),
  registration_number: z.string().trim().max(60, "Registration number is too long").optional(),
  years_of_experience: z
    .number({ invalid_type_error: "Years of experience must be a number" })
    .int("Years of experience must be a whole number")
    .min(0, "Years of experience cannot be negative")
    .max(60, "Enter a realistic number of years")
    .optional(),
  bio: z.string().trim().min(1, "Short bio is required").max(500, "Bio cannot exceed 500 characters").optional(),
  city: z.string().trim().min(1, "City is required").max(80).optional(),
  district: z.string().trim().min(1, "District is required").max(80).optional(),
  area: z.string().trim().min(1, "Area is required").max(80).optional(),
  service_category_ids: z.array(objectId).max(20, "Too many service categories").optional()
});

module.exports = { updateProviderProfileSchema };