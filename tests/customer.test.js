const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
  createCustomerService
} = require("../src/services/customerService");
const Customer = require("../src/models/Customer");
const {
  customerProfileUpdateSchema
} = require("../src/validations/customerValidation");

const validProfile = {
  firstName: "Kamal",
  lastName: "Perera",
  email: "kamal.perera@example.com",
  phone: "+94 77 234 5678",
  address: "24 Flower Road",
  city: "Colombo 07",
  emailUpdates: true,
  bookingAlerts: false
};

function createQuery(result) {
  return {
    populate() {
      return this;
    },
    sort() {
      return this;
    },
    limit() {
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    }
  };
}

describe("Customer profile and dashboard", () => {
  it("persists the frontend notification preferences in the Customer model", () => {
    assert.ok(Customer.schema.paths["preferences.email_updates"]);
    assert.ok(Customer.schema.paths["preferences.booking_alerts"]);
  });

  it("validates the profile fields submitted by the frontend", () => {
    assert.equal(customerProfileUpdateSchema.safeParse(validProfile).success, true);
    assert.equal(
      customerProfileUpdateSchema.safeParse({
        ...validProfile,
        email: "not-an-email"
      }).success,
      false
    );
    assert.equal(
      customerProfileUpdateSchema.safeParse({
        ...validProfile,
        phone: "invalid-phone"
      }).success,
      false
    );
  });

  it("updates the account, address, and notification preferences", async () => {
    const user = {
      _id: new mongoose.Types.ObjectId(),
      user_role: "Customer",
      first_name: "Old",
      last_name: "Name",
      email: "old@example.com",
      async save() {}
    };
    const customer = {
      _id: new mongoose.Types.ObjectId(),
      user_id: user._id,
      profile_details: {
        first_name: "Old",
        address: { country: "Sri Lanka" }
      },
      preferences: { language: "en" },
      async save() {}
    };
    const service = createCustomerService({
      UserModel: { findOne: async () => null },
      CustomerModel: { findOne: async () => customer }
    });

    const profile = await service.updateProfile(user, {
      ...validProfile,
      email: "kamal.updated@example.com"
    });

    assert.equal(user.email, "kamal.updated@example.com");
    assert.equal(customer.profile_details.address.street, "24 Flower Road");
    assert.equal(customer.profile_details.address.country, "Sri Lanka");
    assert.equal(customer.preferences.email_updates, true);
    assert.equal(customer.preferences.booking_alerts, false);
    assert.equal(profile.firstName, "Kamal");
    assert.equal(profile.city, "Colombo 07");
  });

  it("returns dashboard statistics with zero-safe review metrics", async () => {
    const customer = {
      _id: new mongoose.Types.ObjectId(),
      user_id: new mongoose.Types.ObjectId()
    };
    const service = createCustomerService({
      CustomerModel: { findOne: async () => customer },
      BookingModel: {
        countDocuments: async (query) =>
          query.booking_status === "Completed" ? 2 : 5,
        find: () => createQuery([]),
        aggregate: async () => []
      },
      ReviewModel: {
        aggregate: async () => [{ averageRating: 4.5, reviewCount: 2 }]
      },
      ServiceModel: {
        find: () => createQuery([])
      }
    });

    const dashboard = await service.getDashboard({
      _id: customer.user_id,
      user_role: "Customer"
    });

    assert.deepEqual(dashboard.stats, {
      totalBookings: 5,
      completedServices: 2,
      averageRating: 4.5,
      reviewCount: 2
    });
    assert.equal(dashboard.upcomingBooking, null);
    assert.deepEqual(dashboard.popularServices, []);
  });
});
