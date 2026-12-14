const assert = require("node:assert/strict");
const { test } = require("node:test");
const mongoose = require("mongoose");
const {
  createProviderCompareService,
  nextOpenSlot,
  availabilityFor
} = require("../src/services/providerCompareService");

// 2026-12-10 09:10 in Sri Lanka (UTC+05:30)
const NOW = new Date("2026-12-10T03:40:00.000Z");

test("nextOpenSlot starts from the next half hour today when nothing is blocked", () => {
  const slot = nextOpenSlot([], { now: NOW, durationMinutes: 60 });
  assert.deepEqual(slot, {
    date: "2026-12-10",
    time: "09:30",
    starts_at: "2026-12-10T09:30:00+05:30",
    days_from_today: 0
  });
  assert.equal(availabilityFor(slot).status, "available_today");
});

test("nextOpenSlot skips partial blocks and full-day blocks", () => {
  const blocks = [
    { date: "2026-12-10", fullDay: false, startTime: "09:00", endTime: "17:30" },
    { date: "2026-12-11", fullDay: true },
    { date: "2026-12-12", fullDay: false, startTime: "08:00", endTime: "10:00" }
  ];
  const slot = nextOpenSlot(blocks, { now: NOW, durationMinutes: 60 });
  assert.equal(slot.date, "2026-12-12");
  assert.equal(slot.time, "10:00");
  assert.equal(availabilityFor(slot).label, "Limited (in 2 days)");
});

test("nextOpenSlot returns null when every day in the window is blocked", () => {
  const blocks = Array.from({ length: 3 }, (_, i) => ({ date: `2026-12-1${i}`, fullDay: true }));
  assert.equal(nextOpenSlot(blocks, { now: NOW, days: 3 }), null);
  assert.equal(availabilityFor(null).status, "unavailable");
});

const rows = (data) => {
  const chain = { select: () => chain, sort: () => chain, lean: async () => data };
  return chain;
};

function fakeModels() {
  const providerId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const categoryId = new mongoose.Types.ObjectId();
  const serviceId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const customerUserId = new mongoose.Types.ObjectId();

  return {
    ids: { providerId, serviceId },
    models: {
      ProviderModel: {
        find: () =>
          rows([
            {
              _id: providerId,
              user_id: userId,
              provider_type: "Individual",
              experience: { years_of_experience: 8, skills: ["Wiring"] },
              coverage_area: { cities: ["Colombo"], areas: ["Nugegoda"], radius_km: 15 },
              service_category_ids: [categoryId],
              verification_status: "Verified",
              verification_documents: [{ document_type: "NIC" }],
              rating_average: 0,
              rating_count: 0
            }
          ])
      },
      UserModel: {
        find: (query) =>
          rows(
            String(query._id.$in[0]) === String(userId)
              ? [{ _id: userId, first_name: "Kamal", last_name: "Silva", profile_image: "/uploads/k.png" }]
              : [{ _id: customerUserId, first_name: "Rohan", last_name: "Dias" }]
          )
      },
      ServiceModel: {
        find: () =>
          rows([
            {
              _id: serviceId,
              provider_id: providerId,
              category_id: categoryId,
              name: "House wiring",
              price: { amount: 2500, currency: "LKR", pricing_type: "Hourly" },
              duration_minutes: 60,
              fees: { inspection_fee: 500 },
              emergency_callouts: { supported: true, note: "24/7" }
            }
          ])
      },
      ServiceCategoryModel: { find: () => rows([{ _id: categoryId, name: "Electrician" }]) },
      ProviderScheduleModel: { find: () => rows([]) },
      CustomerModel: { find: () => rows([{ _id: customerId, user_id: customerUserId }]) },
      ReviewModel: {
        aggregate: async () => [
          {
            _id: providerId,
            count: 2,
            average: 4.5,
            recent: [{ rating: 5, text: "Great work", customer_id: customerId, submitted_at: NOW }]
          }
        ]
      },
      BookingModel: {
        aggregate: async () => [{ _id: providerId, customers: 5, repeat_customers: 2, completed_jobs: 7 }]
      },
      clock: () => NOW
    }
  };
}

test("compareProviders returns the enriched comparison payload", async () => {
  const { ids, models } = fakeModels();
  const service = createProviderCompareService(models);

  const { providers, missing_ids, max_compare } = await service.compareProviders([String(ids.providerId)]);
  const [provider] = providers;

  assert.equal(max_compare, 3);
  assert.deepEqual(missing_ids, []);
  assert.equal(provider.name, "Kamal Silva");
  assert.equal(provider.category, "Electrician");
  assert.deepEqual(provider.services_offered, ["House wiring"]);
  assert.equal(provider.service.id, String(ids.serviceId));
  assert.equal(provider.pricing.starting_price, 2500);
  assert.equal(provider.pricing.pricing_basis, "Hourly rate");
  assert.equal(provider.pricing.inspection_fee, 500);
  assert.equal(provider.pricing.additional_charges, null);
  assert.equal(provider.feedback.rating, 4.5);
  assert.equal(provider.feedback.reviews, 2);
  assert.equal(provider.feedback.repeat_hire_rate, 40);
  assert.equal(provider.feedback.recent_reviews[0].customer, "Rohan D.");
  assert.equal(provider.availability.status, "available_today");
  assert.equal(provider.availability.emergency_callouts.supported, true);
  assert.deepEqual(provider.verification_documents, ["NIC"]);
});

test("compareProviders rejects invalid input", async () => {
  const service = createProviderCompareService(fakeModels().models);
  const ids = () => String(new mongoose.Types.ObjectId());

  await assert.rejects(service.compareProviders([]), { code: "VALIDATION_ERROR" });
  await assert.rejects(service.compareProviders(["not-an-id"]), { code: "INVALID_IDENTIFIER" });
  await assert.rejects(service.compareProviders([ids(), ids(), ids(), ids()]), { code: "VALIDATION_ERROR" });
});
