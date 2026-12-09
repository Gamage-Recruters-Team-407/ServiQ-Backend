const { z } = require("zod");

const customerProfileUpdateSchema = z.object({
  firstName: z.string().trim().min(1, "First name is required").max(60),
  lastName: z.string().trim().min(1, "Last name is required").max(60),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  phone: z
    .string()
    .trim()
    .max(18, "Phone number cannot exceed 18 characters")
    .refine(
      (value) => value === "" || /^\+?[\d\s\-()]{7,18}$/.test(value),
      "Enter a valid phone number"
    ),
  address: z.string().trim().max(200, "Address cannot exceed 200 characters"),
  city: z.string().trim().max(100, "City cannot exceed 100 characters"),
  emailUpdates: z.boolean(),
  bookingAlerts: z.boolean()
});

module.exports = {
  customerProfileUpdateSchema
};
