const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const {
  SERVICE_STATUSES,
  CATEGORY_STATUSES,
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../src/constants/enums");
const { createAICatalogService } = require("../src/services/aiCatalogService");
const { createAIController } = require("../src/controllers/aiController");
const { createAIRouter } = require("../src/routes/aiRoutes");
const { createAIClient } = require("../src/integrations/aiClient");
const { createRateLimiter } = require("../src/middlewares/rateLimiter");
const { errorHandler, notFoundHandler } = require("../src/middlewares/errorMiddleware");
const { AI_PROVIDERS } = require("../src/config/aiConfig");

function createMockModels() {
  const categories = [
    { _id: "cat-plumb", name: "Plumbing", status: CATEGORY_STATUSES.ACTIVE },
    { _id: "cat-elec", name: "Electrical", status: CATEGORY_STATUSES.ACTIVE },
    { _id: "cat-inactive", name: "Legacy", status: CATEGORY_STATUSES.INACTIVE }
  ];

  const providers = [
    {
      _id: "prov-1",
      provider_type: "Business",
      user_id: {
        first_name: "Kamal",
        last_name: "Perera",
        email: "kamal@private.com",
        phone_number: "+94771234567"
      },
      business_information: { business_name: "Colombo Pro Plumbers" },
      experience: { years_of_experience: 8, skills: ["plumber", "pipe", "leak", "tap"] },
      coverage_area: { cities: ["Colombo", "Nugegoda"], regions: ["Western"] },
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      rating_average: 4.9,
      rating_count: 32
    },
    {
      _id: "prov-2",
      provider_type: "Individual",
      user_id: { first_name: "Nimal", last_name: "Silva" },
      business_information: {},
      experience: { years_of_experience: 3, skills: ["electrician", "wiring"] },
      coverage_area: { cities: ["Kandy"], regions: ["Central"] },
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
      account_status: PROVIDER_ACCOUNT_STATUSES.ACTIVE,
      rating_average: 4.7,
      rating_count: 14
    },
    {
      _id: "prov-suspended",
      provider_type: "Individual",
      user_id: { first_name: "Suspended", last_name: "User" },
      business_information: {},
      experience: { years_of_experience: 5, skills: ["plumber"] },
      coverage_area: { cities: ["Colombo"], regions: ["Western"] },
      verification_status: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
      account_status: PROVIDER_ACCOUNT_STATUSES.SUSPENDED,
      rating_average: 5.0,
      rating_count: 50
    }
  ];

  const services = [
    {
      _id: "svc-1",
      provider_id: "prov-1",
      category_id: "cat-plumb",
      name: "Emergency Pipe Leak Repair",
      description: "Fast plumber for pipe, tap, and sink leaks",
      price: { amount: 4000, currency: "LKR", pricing_type: "Fixed" },
      coverage: { supported_locations: ["Colombo"] },
      status: SERVICE_STATUSES.ACTIVE,
      duration_minutes: 60
    },
    {
      _id: "svc-2",
      provider_id: "prov-2",
      category_id: "cat-elec",
      name: "Home Wiring & Breaker Fix",
      description: "Certified electrician for home wiring",
      price: { amount: 3500, currency: "LKR", pricing_type: "Fixed" },
      coverage: { supported_locations: ["Kandy"] },
      status: SERVICE_STATUSES.ACTIVE,
      duration_minutes: 90
    },
    {
      _id: "svc-inactive",
      provider_id: "prov-1",
      category_id: "cat-plumb",
      name: "Inactive Plumbing Service",
      description: "Should not appear",
      price: { amount: 1000, currency: "LKR", pricing_type: "Fixed" },
      status: SERVICE_STATUSES.INACTIVE
    },
    {
      _id: "svc-suspended-prov",
      provider_id: "prov-suspended",
      category_id: "cat-plumb",
      name: "Suspended Provider Service",
      description: "Should not appear",
      price: { amount: 1500, currency: "LKR", pricing_type: "Fixed" },
      status: SERVICE_STATUSES.ACTIVE
    }
  ];

  const categoryModel = {
    find: (filter) => ({
      lean: async () =>
        categories.filter((c) => !filter?.status || c.status === filter.status)
    })
  };

  const serviceModel = {
    find: (filter) => ({
      limit: () => ({
        lean: async () =>
          services.filter((s) => !filter?.status || s.status === filter.status)
      })
    })
  };

  const providerModel = {
    find: (filter) => ({
      populate: () => ({
        lean: async () =>
          providers.filter((p) => {
            if (filter?.account_status && p.account_status !== filter.account_status) return false;
            if (filter?._id?.$in && !filter._id.$in.includes(p._id)) return false;
            return true;
          })
      })
    })
  };

  return { categoryModel, serviceModel, providerModel };
}

async function startTestServer({ maxRequests = 30 } = {}) {
  const { categoryModel, serviceModel, providerModel } = createMockModels();
  const catalogService = createAICatalogService({
    serviceModel,
    providerModel,
    categoryModel
  });
  const heuristicClient = createAIClient({
    configProvider: () => ({ activeProvider: AI_PROVIDERS.HEURISTIC })
  });
  const controller = createAIController({
    catalogService,
    client: heuristicClient
  });
  const router = createAIRouter({
    controller,
    rateLimiter: createRateLimiter({ windowMs: 60000, maxRequests })
  });

  const app = express();
  app.use(express.json());
  app.use("/api/ai", router);
  app.use(notFoundHandler);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

describe("Dev 19 Phase 2: Core AI APIs, MongoDB Read Integration & Rate Limiting", () => {
  it("should fetch only active services/providers and strip private PII", async () => {
    const { categoryModel, serviceModel, providerModel } = createMockModels();
    const catalogService = createAICatalogService({
      serviceModel,
      providerModel,
      categoryModel
    });

    const candidates = await catalogService.fetchActiveCandidates();
    assert.equal(candidates.length, 2);
    assert.equal(candidates[0].providerName, "Colombo Pro Plumbers");
    assert.equal(candidates[0].email, undefined);
    assert.equal(candidates[0].phone_number, undefined);
  });

  it("POST /api/ai/search should parse query, rank active matches, and validate input", async () => {
    const { baseUrl, close } = await startTestServer();
    try {
      const res = await fetch(`${baseUrl}/api/ai/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "urgent pipe leak plumber in Colombo under 5000 LKR",
          maxResults: 5
        })
      });

      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.data.intent.category, "Plumbing");
      assert.equal(body.data.intent.location, "Colombo");
      assert.equal(body.data.fallbackUsed, true);
      assert.equal(body.data.results[0].providerId, "prov-1");
      assert.ok(body.data.results[0].matchScore > body.data.results[1].matchScore);

      const badRes = await fetch(`${baseUrl}/api/ai/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "x" })
      });
      assert.equal(badRes.status, 400);
      const badBody = await badRes.json();
      assert.equal(badBody.code, "VALIDATION_ERROR");
    } finally {
      await close();
    }
  });

  it("GET /api/ai/recommendations should return ranked recommendations by category and city", async () => {
    const { baseUrl, close } = await startTestServer();
    try {
      const res = await fetch(
        `${baseUrl}/api/ai/recommendations?category=Electrical&location=Kandy&maxBudget=4000&limit=1`
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.data.recommendations.length, 1);
      assert.equal(body.data.recommendations[0].providerId, "prov-2");
    } finally {
      await close();
    }
  });

  it("POST /api/ai/assist should return marketplace guidance and suggestedIntent", async () => {
    const { baseUrl, close } = await startTestServer();
    try {
      const res = await fetch(`${baseUrl}/api/ai/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "I need a plumber in Colombo under 4500",
          sessionId: "sess-1"
        })
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.data.source, "heuristic");
      assert.equal(body.data.sessionId, "sess-1");
      assert.match(body.data.reply, /Plumbing/i);
      assert.equal(body.data.suggestedIntent.category, "Plumbing");

      const emptyRes = await fetch(`${baseUrl}/api/ai/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "   " })
      });
      assert.equal(emptyRes.status, 400);
    } finally {
      await close();
    }
  });

  it("should enforce rate limiting and return 429 when limit is exceeded", async () => {
    const { baseUrl, close } = await startTestServer({ maxRequests: 2 });
    try {
      const req1 = await fetch(`${baseUrl}/api/ai/recommendations`);
      const req2 = await fetch(`${baseUrl}/api/ai/recommendations`);
      const req3 = await fetch(`${baseUrl}/api/ai/recommendations`);

      assert.equal(req1.status, 200);
      assert.equal(req2.status, 200);
      assert.equal(req3.status, 429);
      const body3 = await req3.json();
      assert.equal(body3.code, "RATE_LIMIT_EXCEEDED");
    } finally {
      await close();
    }
  });
});
