const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const { PROVIDER_VERIFICATION_STATUSES, PROVIDER_ACCOUNT_STATUSES } = require("../src/constants/enums");
const { AI_PROVIDERS } = require("../src/config/aiConfig");
const { createAIClient } = require("../src/integrations/aiClient");
const {
  createAIAssistantService,
  mergeConversationalIntent
} = require("../src/services/aiAssistantService");
const { createAIController } = require("../src/controllers/aiController");
const { createAIRouter } = require("../src/routes/aiRoutes");
const { createRateLimiter } = require("../src/middlewares/rateLimiter");
const { errorHandler, notFoundHandler } = require("../src/middlewares/errorMiddleware");

function createMockCatalogService() {
  const candidates = [
    {
      serviceId: "svc-plumb-1",
      providerId: "prov-plumb-1",
      providerName: "Colombo Pro Plumbers",
      categoryName: "Plumbing",
      serviceName: "Pipe Leak Repair",
      serviceDescription: "Fast pipe and sink leak fix",
      skills: ["plumber", "pipe", "leak"],
      priceAmount: 4200,
      currency: "LKR",
      cities: ["Colombo"],
      ratingAverage: 4.9,
      ratingCount: 30,
      verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
      accountStatus: PROVIDER_ACCOUNT_STATUSES.ACTIVE
    },
    {
      serviceId: "svc-elec-1",
      providerId: "prov-elec-1",
      providerName: "Kandy Volt Electricians",
      categoryName: "Electrical",
      serviceName: "Home Wiring Fix",
      serviceDescription: "Wiring and circuit breaker repair",
      skills: ["electrician", "wiring"],
      priceAmount: 3500,
      currency: "LKR",
      cities: ["Kandy"],
      ratingAverage: 4.7,
      ratingCount: 18,
      verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
      accountStatus: PROVIDER_ACCOUNT_STATUSES.ACTIVE
    }
  ];

  return {
    async fetchActiveCandidates() {
      return candidates;
    }
  };
}

describe("Dev 19 Phase 3: Conversational Assistant & Clarification Engine", () => {
  it("should merge multi-turn user history into a unified search intent", () => {
    const merged = mergeConversationalIntent(
      [
        { role: "user", content: "I need a plumber" },
        { role: "assistant", content: "Which city?" }
      ],
      "in Colombo under 5000 LKR tomorrow"
    );

    assert.equal(merged.category, "Plumbing");
    assert.equal(merged.location, "Colombo");
    assert.equal(merged.maxBudget, 5000);
    assert.equal(merged.preferredTimeframe, "tomorrow");
  });

  it("should trigger category clarification options for ambiguous requests", async () => {
    const assistantService = createAIAssistantService({
      catalogService: createMockCatalogService(),
      client: createAIClient({
        configProvider: () => ({ activeProvider: AI_PROVIDERS.HEURISTIC })
      })
    });

    const result = await assistantService.processAssistantMessage({
      message: "I need help at home",
      sessionId: "s-ambiguous"
    });

    assert.equal(result.needsClarification, true);
    assert.deepEqual(result.missingFields, ["category"]);
    assert.ok(result.clarificationOptions.length >= 4);
    assert.equal(result.clarificationOptions[0].field, "category");
    assert.equal(result.suggestedProviders.length, 0);
  });

  it("should ask for location clarification when category is given without city", async () => {
    const assistantService = createAIAssistantService({
      catalogService: createMockCatalogService(),
      client: createAIClient({
        configProvider: () => ({ activeProvider: AI_PROVIDERS.HEURISTIC })
      })
    });

    const result = await assistantService.processAssistantMessage({
      message: "I need an electrician",
      sessionId: "s-no-city"
    });

    assert.equal(result.needsClarification, true);
    assert.deepEqual(result.missingFields, ["location"]);
    assert.equal(result.clarificationOptions[0].field, "location");
    assert.ok(result.suggestedProviders.length > 0);
    assert.equal(result.suggestedProviders[0].links.serviceDetails, "/services/svc-elec-1");
  });

  it("should give a result-based reply for a location follow-up instead of generic model text", async () => {
    let modelCallCount = 0;
    const assistantService = createAIAssistantService({
      catalogService: {
        async fetchActiveCandidates() {
          return [
            {
              serviceId: "svc-ac-1",
              providerId: "prov-ac-1",
              providerName: "Colombo AC Services",
              categoryName: "AC Repair",
              serviceName: "Home AC Repair & Maintenance",
              priceAmount: 4500,
              cities: ["Ratnapura"],
              supportedLocations: ["Colombo"],
              ratingAverage: 4.8,
              ratingCount: 12,
              verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
              accountStatus: PROVIDER_ACCOUNT_STATUSES.ACTIVE
            }
          ];
        }
      },
      client: {
        async generateText() {
          modelCallCount += 1;
          return { text: "Thanks!", source: "ai" };
        }
      }
    });

    const result = await assistantService.processAssistantMessage({
      message: "in Colombo",
      history: [{ role: "user", content: "I need AC repair" }]
    });

    assert.equal(modelCallCount, 0);
    assert.equal(result.suggestedProviders.length, 1);
    assert.match(result.reply, /found 1 verified AC & Appliance Repair match in Colombo/i);
    assert.doesNotMatch(result.reply, /thanks/i);
  });

  it("should return marketplace FAQ guidance without triggering clarification", async () => {
    const assistantService = createAIAssistantService({
      catalogService: createMockCatalogService(),
      client: createAIClient({
        configProvider: () => ({ activeProvider: AI_PROVIDERS.HEURISTIC })
      })
    });

    const result = await assistantService.processAssistantMessage({
      message: "How can I compare providers?",
      sessionId: "s-faq"
    });

    assert.equal(result.needsClarification, false);
    assert.match(result.reply, /compare/i);
    assert.equal(result.quickActions[0].href, "/services/compare");
  });

  it("POST /api/ai/assist should handle multi-turn context and return direct booking links", async () => {
    const catalogService = createMockCatalogService();
    const client = createAIClient({
      configProvider: () => ({ activeProvider: AI_PROVIDERS.HEURISTIC })
    });
    const controller = createAIController({ catalogService, client });
    const router = createAIRouter({
      controller,
      rateLimiter: createRateLimiter({ windowMs: 60000, maxRequests: 20 })
    });

    const app = express();
    app.use(express.json());
    app.use("/api/ai", router);
    app.use(notFoundHandler);
    app.use(errorHandler);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/ai/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: "s-multi",
          history: [{ role: "user", content: "I need a plumber" }],
          message: "in Colombo under 5000 LKR"
        })
      });

      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.data.needsClarification, false);
      assert.equal(body.data.mergedIntent.category, "Plumbing");
      assert.equal(body.data.mergedIntent.location, "Colombo");
      assert.equal(body.data.suggestedProviders[0].providerId, "prov-plumb-1");
      assert.match(
        body.data.suggestedProviders[0].links.bookNow,
        /\/bookings\/new\?providerId=prov-plumb-1&serviceId=svc-plumb-1/
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
