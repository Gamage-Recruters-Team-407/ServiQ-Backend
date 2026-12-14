const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  AI_PROVIDERS,
  DEFAULT_SCORING_WEIGHTS,
  getAIConfig
} = require("../src/config/aiConfig");
const {
  parseQuerySchema,
  extractedIntentSchema,
  recommendProvidersSchema,
  assistantMessageSchema
} = require("../src/validations/aiValidation");
const { createAIClient, parseJsonResponse } = require("../src/integrations/aiClient");
const {
  buildIntentExtractionPrompts,
  buildRecommendationRationalePrompt,
  buildAssistantSystemPrompt
} = require("../src/services/aiPromptService");
const {
  heuristicParseIntent,
  parseSearchIntent,
  scoreProviderCandidate,
  rankProviderCandidates
} = require("../src/services/aiSearchService");
const {
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../src/constants/enums");

describe("Dev 19 Phase 1: AI Search & Recommendation Foundation", () => {
  describe("AI Config & Scoring Weights", () => {
    it("should have normalized default scoring weights summing to 1.0", () => {
      const sum = Object.values(DEFAULT_SCORING_WEIGHTS).reduce((acc, val) => acc + val, 0);
      assert.ok(Math.abs(sum - 1.0) < 1e-6);
    });

    it("should default to heuristic provider when GEMINI_API_KEY is absent", () => {
      const prevGemini = process.env.GEMINI_API_KEY;
      delete process.env.GEMINI_API_KEY;

      const config = getAIConfig();
      assert.equal(config.activeProvider, AI_PROVIDERS.HEURISTIC);

      if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    });
  });

  describe("Zod Validation Schemas", () => {
    it("should validate valid search queries and reject short or empty queries", () => {
      const valid = parseQuerySchema.safeParse({ query: "plumber in Colombo under 5000" });
      assert.equal(valid.success, true);
      assert.equal(valid.data.maxResults, 10);

      const invalid = parseQuerySchema.safeParse({ query: "a" });
      assert.equal(invalid.success, false);
    });

    it("should require either query or intent for recommendation requests", () => {
      assert.equal(recommendProvidersSchema.safeParse({}).success, false);
      assert.equal(recommendProvidersSchema.safeParse({ query: "ac repair" }).success, true);
      assert.equal(
        recommendProvidersSchema.safeParse({ intent: { category: "Plumbing" } }).success,
        true
      );
    });

    it("should validate assistant messages and chat history", () => {
      const valid = assistantMessageSchema.safeParse({
        message: "How do I find an electrician?",
        history: [{ role: "user", content: "Hi" }]
      });
      assert.equal(valid.success, true);

      const emptyMsg = assistantMessageSchema.safeParse({ message: "   " });
      assert.equal(emptyMsg.success, false);
    });
  });

  describe("AI Prompt Service", () => {
    it("should include ServiQ categories, cities, and JSON instructions in intent prompts", () => {
      const { systemPrompt, userPrompt } = buildIntentExtractionPrompts("leak in sink", "Kandy");
      assert.match(systemPrompt, /Plumbing/);
      assert.match(systemPrompt, /Colombo/);
      assert.match(userPrompt, /leak in sink/);
      assert.match(userPrompt, /Kandy/);
    });

    it("should build marketplace-guarded system prompt for assistant", () => {
      const prompt = buildAssistantSystemPrompt();
      assert.match(prompt, /ServiQ Assistant/);
      assert.match(prompt, /decline off-topic/i);
    });

    it("should build rationale prompt with candidate and intent metadata", () => {
      const { userPrompt } = buildRecommendationRationalePrompt(
        { providerName: "Lanka Fix", serviceName: "Pipe Repair", ratingAverage: 4.9 },
        { category: "Plumbing", location: "Colombo", maxBudget: 5000 }
      );
      const parsed = JSON.parse(userPrompt);
      assert.equal(parsed.providerName, "Lanka Fix");
      assert.equal(parsed.intent.category, "Plumbing");
    });
  });

  describe("AI Client Adapter", () => {
    it("should strip markdown fences when parsing JSON responses", () => {
      const parsed = parseJsonResponse('```json\n{"category":"Plumbing"}\n```');
      assert.equal(parsed.category, "Plumbing");
    });

    it("should parse Gemini JSON response when API key is configured", async () => {
      const client = createAIClient({
        configProvider: () => ({
          activeProvider: AI_PROVIDERS.GEMINI,
          geminiApiKey: "test-key",
          model: "gemini-2.0-flash",
          timeoutMs: 2000
        }),
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        category: "Electrical",
                        skills: ["wiring"],
                        location: "Colombo",
                        maxBudget: 4500,
                        currency: "LKR",
                        urgency: "urgent",
                        preferredTimeframe: "today",
                        keywords: ["wiring", "colombo"],
                        confidence: 0.92
                      })
                    }
                  ]
                }
              }
            ]
          })
        })
      });

      const result = await client.generateStructuredJSON({
        systemPrompt: "sys",
        userPrompt: "urgent wiring fix in colombo under 4500",
        fallbackFn: () => ({ category: null })
      });

      assert.equal(result.source, "ai");
      assert.equal(result.data.category, "Electrical");
      assert.equal(result.data.maxBudget, 4500);
    });

    it("should fall back cleanly to heuristic on API failure", async () => {
      const client = createAIClient({
        configProvider: () => ({
          activeProvider: AI_PROVIDERS.GEMINI,
          geminiApiKey: "test-key",
          model: "gemini-2.0-flash",
          timeoutMs: 2000
        }),
        fetchImpl: async () => {
          throw new Error("Network timeout");
        }
      });

      const result = await client.generateStructuredJSON({
        systemPrompt: "sys",
        userPrompt: "plumber",
        fallbackFn: () => ({ category: "Plumbing" })
      });

      assert.equal(result.source, "heuristic");
      assert.equal(result.data.category, "Plumbing");
    });
  });

  describe("Heuristic Intent Parser & Provider Scoring Matrix", () => {
    it("should extract category, location, budget, urgency, and timeframe heuristically", async () => {
      const client = createAIClient({
        configProvider: () => ({ activeProvider: AI_PROVIDERS.HEURISTIC })
      });

      const intent = await parseSearchIntent(
        "Urgent pipe leak plumber in Colombo under 5000 LKR tomorrow",
        { client }
      );

      assert.equal(intent.source, "heuristic");
      assert.equal(intent.category, "Plumbing");
      assert.equal(intent.location, "Colombo");
      assert.equal(intent.maxBudget, 5000);
      assert.equal(intent.urgency, "urgent");
      assert.equal(intent.preferredTimeframe, "tomorrow");
      assert.ok(intent.skills.includes("plumber"));
      assert.ok(extractedIntentSchema.safeParse(intent).success);
    });

    it("should rank verified, matching-location, budget-fitting providers highest", () => {
      const intent = heuristicParseIntent("plumber pipe leak in Colombo under 5000 LKR");

      const candidates = [
        {
          providerId: "p-suspended",
          providerName: "Suspended Co",
          categoryName: "Plumbing",
          serviceName: "Pipe Leak Fix",
          priceAmount: 3000,
          cities: ["Colombo"],
          ratingAverage: 5.0,
          ratingCount: 20,
          verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
          accountStatus: PROVIDER_ACCOUNT_STATUSES.SUSPENDED
        },
        {
          providerId: "p-expensive-kandy",
          providerName: "Kandy Expensive",
          categoryName: "Plumbing",
          serviceName: "General Plumbing",
          priceAmount: 12000,
          cities: ["Kandy"],
          ratingAverage: 4.0,
          ratingCount: 5,
          verificationStatus: PROVIDER_VERIFICATION_STATUSES.PENDING,
          accountStatus: PROVIDER_ACCOUNT_STATUSES.ACTIVE
        },
        {
          providerId: "p-best",
          providerName: "Colombo Pro Plumbers",
          categoryName: "Plumbing",
          serviceName: "Urgent Pipe Leak Repair",
          serviceDescription: "Fast plumber for pipe and tap leaks",
          skills: ["plumber", "pipe", "leak"],
          priceAmount: 4200,
          cities: ["Colombo"],
          ratingAverage: 4.9,
          ratingCount: 35,
          verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
          accountStatus: PROVIDER_ACCOUNT_STATUSES.ACTIVE
        }
      ];

      const ranked = rankProviderCandidates(candidates, intent, { limit: 5 });

      assert.equal(ranked.length, 1);
      assert.equal(ranked[0].providerId, "p-best");
      assert.ok(ranked[0].recommendationReasons.includes("Verified ServiQ provider"));
      assert.ok(ranked[0].recommendationReasons.includes("Serves Colombo"));
    });

    it("should exclude candidates that miss an explicitly requested category, city, or budget", () => {
      const intent = heuristicParseIntent("tutor in Galle under 1000 LKR");
      const candidates = [
        {
          providerId: "wrong-category",
          categoryName: "Plumbing",
          serviceName: "Plumbing",
          priceAmount: 500,
          cities: ["Galle"]
        },
        {
          providerId: "over-budget",
          categoryName: "Tutoring",
          serviceName: "Math tutoring",
          priceAmount: 1500,
          cities: ["Galle"]
        },
        {
          providerId: "wrong-city",
          categoryName: "Tutoring",
          serviceName: "Math tutoring",
          priceAmount: 500,
          cities: ["Colombo"]
        }
      ];

      assert.equal(intent.category, "Tutoring");
      assert.deepEqual(rankProviderCandidates(candidates, intent, { limit: 5 }), []);
    });

    it("should match AC Repair listings to the AC & Appliance Repair intent", () => {
      const intent = heuristicParseIntent("AC repair in Colombo");
      const candidates = [
        {
          providerId: "ac-provider",
          categoryName: "AC Repair",
          serviceName: "Home AC Repair & Maintenance",
          priceAmount: 4500,
          cities: ["Ratnapura"],
          supportedLocations: ["Colombo"],
          ratingAverage: 4.8,
          ratingCount: 12,
          verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED,
          accountStatus: PROVIDER_ACCOUNT_STATUSES.ACTIVE
        },
        {
          providerId: "plumbing-provider",
          categoryName: "Plumbing",
          serviceName: "AC Pipe Repair",
          priceAmount: 3000,
          cities: ["Colombo"]
        }
      ];

      const ranked = rankProviderCandidates(candidates, intent, { limit: 5 });

      assert.equal(intent.category, "AC & Appliance Repair");
      assert.deepEqual(ranked.map((candidate) => candidate.providerId), ["ac-provider"]);
    });

    it("should rank recommendations by rating before limiting when requested", () => {
      const candidates = [
        {
          providerId: "higher-match",
          priceAmount: 2500,
          cities: ["Colombo"],
          ratingAverage: 4.7,
          ratingCount: 20,
          verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED
        },
        {
          providerId: "higher-rating",
          priceAmount: 2500,
          cities: ["Colombo"],
          ratingAverage: 4.9,
          ratingCount: 2,
          verificationStatus: PROVIDER_VERIFICATION_STATUSES.PENDING
        }
      ];

      const ranked = rankProviderCandidates(
        candidates,
        { location: "Colombo" },
        { limit: 1, sortBy: "rating" }
      );

      assert.equal(ranked.length, 1);
      assert.equal(ranked[0].providerId, "higher-rating");
    });

    it("should return structured score breakdown from scoreProviderCandidate", () => {
      const score = scoreProviderCandidate(
        {
          categoryName: "Electrical",
          serviceName: "Wiring Fix",
          priceAmount: 2500,
          cities: ["Galle"],
          ratingAverage: 4.6,
          ratingCount: 10,
          verificationStatus: PROVIDER_VERIFICATION_STATUSES.VERIFIED
        },
        {
          category: "Electrical",
          skills: ["wiring"],
          keywords: ["wiring"],
          location: "Galle",
          maxBudget: 3000,
          currency: "LKR"
        }
      );

      assert.ok(score.totalScore > 0.9);
      assert.equal(score.breakdown.categoryScore, 1);
      assert.equal(score.breakdown.priceScore, 1);
      assert.equal(score.breakdown.proximityScore, 1);
    });
  });
});
