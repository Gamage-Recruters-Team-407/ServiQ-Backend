const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const { createPublicProviderService } = require("../src/services/publicproviderService");
const { createProviderCompareService } = require("../src/services/providerCompareService");

function query(rows) {
  const chain = {
    select() { return chain; },
    sort() { return chain; },
    lean: async () => rows
  };
  return chain;
}

function fixtures() {
  const providerId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const categoryId = new mongoose.Types.ObjectId();
  const serviceId = new mongoose.Types.ObjectId();
  const provider = {
    _id: providerId,
    user_id: userId,
    provider_type: "Individual",
    account_status: "Active",
    verification_status: "Verified",
    experience: { years_of_experience: 6, skills: ["Electrical work"], bio: "Home electrician" },
    coverage_area: { cities: ["Colombo"], regions: ["Western"], radius_km: 20 },
    rating_average: 4.7,
    rating_count: 12,
    verification_documents: [{ document_type: "NIC" }]
  };
  const user = {
    _id: userId,
    first_name: "Milan",
    last_name: "Perera",
    profile_image: "/uploads/milan.jpg",
    phone_number: "+94112223344",
    account_status: "Active"
  };
  const service = {
    _id: serviceId,
    provider_id: providerId,
    category_id: categoryId,
    name: "Electrical repairs",
    status: "Active",
    price: { amount: 2500, currency: "LKR", pricing_type: "Hourly" },
    duration_minutes: 60
  };
  const category = { _id: categoryId, name: "Electrical", slug: "electrical", status: "Active" };

  const models = {
    ProviderModel: { find: () => query([provider]) },
    UserModel: { find: () => query([user]) },
    ServiceModel: { find: () => query([service]) },
    ServiceCategoryModel: { find: () => query([category]) },
    AvailabilityModel: { find: () => query([]) },
    ReviewModel: { aggregate: async () => [] },
    BookingModel: { aggregate: async () => [] },
    CustomerModel: { find: () => query([]) },
    clock: () => new Date("2026-12-10T03:40:00.000Z")
  };

  return { category, models, provider, providerId, service, serviceId, user, userId };
}

test("public provider discovery returns active profile fields and service categories", async () => {
  const fixture = fixtures();
  const service = createPublicProviderService(fixture.models);
  const providers = await service.getCustomerProviderList();

  assert.equal(providers.length, 1);
  assert.equal(providers[0].provider_id, String(fixture.providerId));
  assert.equal(providers[0].name, "Milan Perera");
  assert.equal(providers[0].service_categories[0].name, "Electrical");
  assert.equal(providers[0].experience.years, 6);
  assert.deepEqual(providers[0].coverage_areas.cities, ["Colombo"]);
});

test("provider comparison returns the Dev07-compatible public response shape", async () => {
  const fixture = fixtures();
  const service = createProviderCompareService(fixture.models);
  const result = await service.compareProviders([String(fixture.providerId)]);
  const [provider] = result.providers;

  assert.equal(result.max_compare, 3);
  assert.deepEqual(result.missing_ids, []);
  assert.equal(provider.id, String(fixture.providerId));
  assert.equal(provider.name, "Milan Perera");
  assert.equal(provider.category, "Electrical");
  assert.deepEqual(provider.services_offered, ["Electrical repairs"]);
  assert.equal(provider.pricing.starting_price, 2500);
  assert.equal(provider.pricing.pricing_basis, "Hourly rate");
  assert.equal(provider.feedback.rating, 4.7);
  assert.equal(provider.feedback.reviews, 12);
  assert.equal(provider.availability.status, "unavailable");
});

test("provider comparison rejects empty, invalid, and over-limit ID lists", async () => {
  const service = createProviderCompareService(fixtures().models);
  const id = () => String(new mongoose.Types.ObjectId());

  await assert.rejects(service.compareProviders([]), { code: "VALIDATION_ERROR" });
  await assert.rejects(service.compareProviders(["invalid"]), { code: "INVALID_IDENTIFIER" });
  await assert.rejects(service.compareProviders([id(), id(), id(), id()]), { code: "VALIDATION_ERROR" });
});
