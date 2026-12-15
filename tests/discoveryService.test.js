const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const { createDiscoveryService } = require("../src/services/discoveryService");

const ids = {
  category: new mongoose.Types.ObjectId(),
  inactiveCategory: new mongoose.Types.ObjectId(),
  provider: new mongoose.Types.ObjectId(),
  categoryProvider: new mongoose.Types.ObjectId(),
  thirdProvider: new mongoose.Types.ObjectId(),
  user: new mongoose.Types.ObjectId(),
  categoryUser: new mongoose.Types.ObjectId(),
  thirdUser: new mongoose.Types.ObjectId(),
  service: new mongoose.Types.ObjectId(),
  categoryService: new mongoose.Types.ObjectId(),
  thirdService: new mongoose.Types.ObjectId(),
  inactiveService: new mongoose.Types.ObjectId()
};

const categories = [
  { _id: ids.category, name: "Electrical", slug: "electrical", description: "Electrical services", status: "Active" },
  { _id: ids.inactiveCategory, name: "Archived", slug: "archived", status: "Inactive" }
];
const providers = [{
  _id: ids.provider,
  user_id: ids.user,
  provider_type: "Individual",
  business_information: {},
  experience: { years_of_experience: 7 },
  coverage_area: { cities: ["Colombo"], regions: ["Western"] },
  rating_average: 4.2,
  rating_count: 5,
  account_status: "Active",
  verification_status: "Verified"
}];
const users = [{
  _id: ids.user,
  first_name: "Milan",
  last_name: "Perera",
  account_status: "Active"
}];
const services = [
  {
    _id: ids.service,
    provider_id: ids.provider,
    category_id: ids.category,
    name: "Electrical repair",
    description: "Repair switches and sockets",
    price: { amount: 2500, currency: "LKR", pricing_type: "Hourly" },
    coverage: { coverage_area: "Colombo", supported_locations: ["Dehiwala"] },
    duration_minutes: 90,
    images: ["https://example.test/service.jpg"],
    status: "Active",
    created_at: new Date("2026-01-01")
  },
  {
    _id: ids.inactiveService,
    provider_id: ids.provider,
    category_id: ids.category,
    name: "Inactive service",
    description: "No longer listed",
    price: { amount: 100, currency: "LKR" },
    status: "Inactive"
  }
];

function getPath(object, path) {
  return path.split(".").reduce((value, part) => value?.[part], object);
}

function matches(document, filter = {}) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return expected.some((part) => matches(document, part));
    if (key === "$and") return expected.every((part) => matches(document, part));

    const actual = getPath(document, key);
    if (expected instanceof RegExp) {
      return Array.isArray(actual)
        ? actual.some((value) => expected.test(String(value)))
        : expected.test(String(actual || ""));
    }
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      if (expected.$in && !expected.$in.some((value) => String(value) === String(actual))) return false;
      if (expected.$gte !== undefined && actual < expected.$gte) return false;
      if (expected.$lte !== undefined && actual > expected.$lte) return false;
      return true;
    }
    return String(actual) === String(expected);
  });
}

function makeModel(documents) {
  return {
    find(filter = {}) {
      const state = { sort: null, skip: 0, limit: Infinity };
      const chain = {
        select() { return chain; },
        sort(value) { state.sort = value; return chain; },
        skip(value) { state.skip = value; return chain; },
        limit(value) { state.limit = value; return chain; },
        lean: async () => {
          let result = documents.filter((document) => matches(document, filter));
          if (state.sort) {
            const [field, direction] = Object.entries(state.sort)[0];
            result = [...result].sort((a, b) => {
              const left = getPath(a, field);
              const right = getPath(b, field);
              const diff = typeof left === "number" && typeof right === "number"
                ? left - right
                : String(left || "").localeCompare(String(right || ""));
              return diff * direction;
            });
          }
          return result.slice(state.skip, state.skip + state.limit);
        }
      };
      return chain;
    },
    findOne(filter = {}) {
      const document = documents.find((item) => matches(item, filter)) || null;
      const chain = {
        select() { return chain; },
        lean: async () => document
      };
      return chain;
    },
    countDocuments: async (filter = {}) => documents.filter((document) => matches(document, filter)).length
  };
}

function createService({
  userDocuments = users,
  providerDocuments = providers,
  serviceDocuments = services
} = {}) {
  return createDiscoveryService({
    ServiceCategoryModel: makeModel(categories),
    ServiceModel: makeModel(serviceDocuments),
    ProviderModel: makeModel(providerDocuments),
    UserModel: makeModel(userDocuments)
  });
}

function createAdvancedService() {
  const secondProvider = {
    _id: ids.categoryProvider,
    user_id: ids.categoryUser,
    provider_type: "Business",
    business_information: { business_name: "Amara Electrical" },
    experience: { years_of_experience: 4 },
    coverage_area: { cities: ["Kandy"], regions: ["Central"] },
    rating_average: 4.8,
    rating_count: 20,
    account_status: "Active",
    verification_status: "Verified"
  };
  const thirdProvider = {
    _id: ids.thirdProvider,
    user_id: ids.thirdUser,
    provider_type: "Individual",
    business_information: {},
    experience: { years_of_experience: 9 },
    coverage_area: { cities: ["Galle"], regions: ["Southern"] },
    rating_average: 3.2,
    rating_count: 2,
    account_status: "Active",
    verification_status: "Verified"
  };
  const secondService = {
    _id: ids.categoryService,
    provider_id: ids.categoryProvider,
    category_id: ids.category,
    name: "Electrical installation",
    description: "Install electrical fixtures",
    price: { amount: 1500, currency: "LKR", pricing_type: "Fixed" },
    coverage: { coverage_area: "Kandy", supported_locations: ["Peradeniya"] },
    status: "Active"
  };
  const thirdService = {
    _id: ids.thirdService,
    provider_id: ids.thirdProvider,
    category_id: ids.category,
    name: "Electrical wiring",
    description: "Home wiring service",
    price: { amount: 1000, currency: "LKR", pricing_type: "Hourly" },
    coverage: { coverage_area: "Galle", supported_locations: ["Hikkaduwa"] },
    status: "Active"
  };
  return createService({
    userDocuments: [
      ...users,
      { _id: ids.categoryUser, first_name: "Amara", last_name: "Silva", account_status: "Active" },
      { _id: ids.thirdUser, first_name: "Nimal", last_name: "Fernando", account_status: "Active" }
    ],
    providerDocuments: [...providers, secondProvider, thirdProvider],
    serviceDocuments: [...services, secondService, thirdService]
  });
}

function providerIds(result) {
  return result.map((entry) => entry.provider.id);
}

test("lists active categories and services with actual category, price and location data", async () => {
  const discovery = createService();
  const [categoryList, result] = await Promise.all([
    discovery.getCategories(),
    discovery.listServices({ limit: 10 })
  ]);

  assert.equal(categoryList.length, 1);
  assert.equal(categoryList[0].name, "Electrical");
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, "Electrical repair");
  assert.equal(result.items[0].price.amount, 2500);
  assert.equal(result.items[0].category.name, "Electrical");
  assert.deepEqual(result.items[0].coverage.supported_locations, ["Dehiwala"]);
});

test("searches and filters services by active category, location and price", async () => {
  const discovery = createService();
  const result = await discovery.listServices({
    q: "switches",
    category_id: String(ids.category),
    location: "Dehiwala",
    price_min: "2000",
    price_max: "3000",
    currency: "LKR"
  });

  assert.equal(result.items.length, 1);
  assert.deepEqual((await discovery.listServices({ category_id: String(ids.inactiveCategory) })).items, []);
});

test("retrieves a service by MongoDB ID and discovers the matching verified provider", async () => {
  const discovery = createService();
  const detail = await discovery.getServiceById(String(ids.service));
  const providerResult = await discovery.discoverProviders({ service_id: String(ids.service) });

  assert.equal(detail.id, String(ids.service));
  assert.equal(detail.name, "Electrical repair");
  assert.equal(detail.provider.name, "Milan Perera");
  assert.equal(providerResult.length, 1);
  assert.equal(providerResult[0].provider.years_of_experience, 7);
  assert.equal(providerResult[0].provider.provider_type, "Individual");
  assert.equal(providerResult[0].provider.rating_average, 4.2);
  assert.deepEqual(providerResult[0].provider.coverage_area.cities, ["Colombo"]);
  assert.equal(providerResult[0].services[0].price.amount, 2500);
  assert.equal("rating" in providerResult[0].provider, false);
  assert.equal("availability" in providerResult[0].provider, false);
});

test("discovers all providers with active services in the requested category", async () => {
  const secondProvider = {
    _id: ids.categoryProvider,
    user_id: ids.categoryUser,
    provider_type: "Individual",
    business_information: {},
    experience: { years_of_experience: 4 },
    account_status: "Active",
    verification_status: "Verified"
  };
  const secondUser = {
    _id: ids.categoryUser,
    first_name: "Amara",
    last_name: "Silva",
    account_status: "Active"
  };
  const secondService = {
    _id: ids.categoryService,
    provider_id: ids.categoryProvider,
    category_id: ids.category,
    name: "Electrical installation",
    description: "Install electrical fixtures",
    price: { amount: 3500, currency: "LKR", pricing_type: "Fixed" },
    status: "Active"
  };
  const discovery = createService({
    userDocuments: [...users, secondUser],
    providerDocuments: [...providers, secondProvider],
    serviceDocuments: [...services, secondService]
  });

  const result = await discovery.discoverProviders({ category_id: String(ids.category) });
  const matchingServices = result.flatMap((entry) => entry.services);

  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((entry) => entry.provider.id).sort(),
    [String(ids.provider), String(ids.categoryProvider)].sort()
  );
  assert.deepEqual(
    matchingServices.map((service) => service.id).sort(),
    [String(ids.service), String(ids.categoryService)].sort()
  );
  assert.equal(matchingServices.find((service) => service.id === String(ids.categoryService)).name, "Electrical installation");
});

test("filters discovery by provider name, service name and provider type", async () => {
  const discovery = createAdvancedService();

  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id: String(ids.category), q: "Amara" })),
    [String(ids.categoryProvider)]
  );
  const serviceSearch = await discovery.discoverProviders({
    category_id: String(ids.category),
    q: "installation"
  });
  assert.deepEqual(providerIds(serviceSearch), [String(ids.categoryProvider)]);
  assert.equal(serviceSearch[0].services[0].name, "Electrical installation");
  assert.deepEqual(
    providerIds(await discovery.discoverProviders({
      category_id: String(ids.category),
      provider_type: "Business"
    })),
    [String(ids.categoryProvider)]
  );
});

test("filters discovery by provider or service location, service price and minimum rating", async () => {
  const discovery = createAdvancedService();
  const categoryId = String(ids.category);

  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id: categoryId, location: "Peradeniya" })),
    [String(ids.categoryProvider)]
  );
  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id: categoryId, location: "Western" })),
    [String(ids.provider)]
  );
  assert.deepEqual(
    providerIds(await discovery.discoverProviders({
      category_id: categoryId,
      price_min: "1400",
      price_max: "2000",
      currency: "LKR"
    })),
    [String(ids.categoryProvider)]
  );
  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id: categoryId, min_rating: "4.5" })),
    [String(ids.categoryProvider)]
  );
});

test("combines discovery filters and sorts by actual provider and service fields", async () => {
  const discovery = createAdvancedService();
  const category_id = String(ids.category);

  const combined = await discovery.discoverProviders({
    category_id,
    q: "installation",
    provider_type: "Business",
    location: "Kandy",
    price_min: "1000",
    price_max: "2000",
    currency: "LKR",
    min_rating: "4.5",
    sort: "highest_rated"
  });
  assert.deepEqual(providerIds(combined), [String(ids.categoryProvider)]);

  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id, sort: "highest_rated" })),
    [String(ids.categoryProvider), String(ids.provider), String(ids.thirdProvider)]
  );
  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id, sort: "lowest_price", currency: "LKR" })),
    [String(ids.thirdProvider), String(ids.categoryProvider), String(ids.provider)]
  );
  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id, sort: "experience" })),
    [String(ids.thirdProvider), String(ids.provider), String(ids.categoryProvider)]
  );
  assert.deepEqual(
    providerIds(await discovery.discoverProviders({ category_id, sort: "recommended" })),
    [String(ids.categoryProvider), String(ids.provider), String(ids.thirdProvider)]
  );
});

test("rejects invalid provider discovery filters", async () => {
  const discovery = createAdvancedService();
  const category_id = String(ids.category);

  await assert.rejects(discovery.discoverProviders({ category_id, provider_type: "Agency" }), {
    code: "VALIDATION_ERROR"
  });
  await assert.rejects(discovery.discoverProviders({ category_id, location: ["Kandy"] }), {
    code: "VALIDATION_ERROR"
  });
  await assert.rejects(discovery.discoverProviders({ category_id, price_min: "-1" }), {
    code: "VALIDATION_ERROR"
  });
  await assert.rejects(discovery.discoverProviders({
    category_id,
    price_min: "2000",
    price_max: "1000",
    currency: "LKR"
  }), { code: "VALIDATION_ERROR" });
  await assert.rejects(discovery.discoverProviders({
    category_id,
    price_min: "100",
    currency: "invalid"
  }), { code: "VALIDATION_ERROR" });
  await assert.rejects(discovery.discoverProviders({ category_id, price_min: "100" }), {
    code: "VALIDATION_ERROR"
  });
  await assert.rejects(discovery.discoverProviders({ category_id, min_rating: "5.1" }), {
    code: "VALIDATION_ERROR"
  });
  await assert.rejects(discovery.discoverProviders({ category_id, sort: "random" }), {
    code: "VALIDATION_ERROR"
  });
  await assert.rejects(discovery.discoverProviders({ category_id, sort: "lowest_price" }), {
    code: "VALIDATION_ERROR"
  });
});

test("returns no data for inactive services and rejects invalid service IDs", async () => {
  const discovery = createService();
  assert.equal(await discovery.getServiceById(String(ids.inactiveService)), null);
  assert.deepEqual(await discovery.discoverProviders({ service_id: String(ids.inactiveService) }), []);
  assert.deepEqual(await discovery.discoverProviders({ category_id: String(ids.inactiveCategory) }), []);
  await assert.rejects(discovery.getServiceById("invalid"), { code: "INVALID_IDENTIFIER" });
  await assert.rejects(discovery.discoverProviders({ category_id: "invalid" }), { code: "INVALID_IDENTIFIER" });
  await assert.rejects(discovery.discoverProviders({}), { code: "VALIDATION_ERROR" });
});

test("does not list a service when its provider user account is inactive", async () => {
  const discovery = createService({
    userDocuments: [{ ...users[0], account_status: "Inactive" }]
  });
  const result = await discovery.listServices();
  assert.deepEqual(result.items, []);
});
