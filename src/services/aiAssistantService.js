const { KNOWN_SERVICE_CATEGORIES, SRI_LANKA_CITIES } = require("../config/aiConfig");
const { aiClient } = require("../integrations/aiClient");
const { buildAssistantSystemPrompt } = require("./aiPromptService");
const { heuristicParseIntent, rankProviderCandidates } = require("./aiSearchService");
const { aiCatalogService } = require("./aiCatalogService");
const { evaluateInputGuardrails } = require("./aiGuardrailService");

const FAQ_ENTRIES = [
  {
    pattern: /\b(compare|comparison|side by side|difference)\b/i,
    reply:
      "You can compare multiple ServiQ providers side by side on pricing, ratings, experience, and availability using the Provider Comparison page.",
    quickActions: [{ label: "Compare Providers", href: "/services/compare" }]
  },
  {
    pattern: /\b(book|booking|schedule|appointment|reserve)\b/i,
    reply:
      "To book a service on ServiQ: search for a service, select a verified provider, choose an available date and time slot, and submit your booking request.",
    quickActions: [{ label: "Browse Services", href: "/services" }]
  },
  {
    pattern: /\b(pay|payment|escrow|refund|checkout)\b/i,
    reply:
      "Payments on ServiQ are linked directly to your booking. You can view upfront pricing on each service page and track payment status from your booking details.",
    quickActions: [{ label: "My Bookings", href: "/customer/bookings" }]
  },
  {
    pattern: /\b(review|rating|feedback)\b/i,
    reply:
      "Customers can submit ratings and reviews after a booked service is marked completed, helping keep provider quality transparent.",
    quickActions: [{ label: "My Reviews", href: "/customer/reviews" }]
  },
  {
    pattern: /\b(dispute|complaint|problem|issue)\b/i,
    reply:
      "If you experience an issue with a booking or service delivery, you can raise a dispute with supporting details from your Customer Disputes page.",
    quickActions: [{ label: "Customer Disputes", href: "/customer/disputes" }]
  }
];

/**
 * Merges extracted search intents across conversation history and the latest user message.
 */
function mergeConversationalIntent(history = [], latestMessage = "") {
  const userMessages = [
    ...history.filter((m) => m.role === "user").map((m) => m.content),
    latestMessage
  ].filter(Boolean);

  const merged = {
    category: null,
    skills: [],
    location: null,
    maxBudget: null,
    currency: "LKR",
    urgency: "normal",
    preferredTimeframe: null,
    keywords: [],
    confidence: 0.35,
    source: "heuristic"
  };

  const skillSet = new Set();
  const keywordSet = new Set();

  for (const text of userMessages) {
    const parsed = heuristicParseIntent(text);
    if (parsed.category) merged.category = parsed.category;
    if (parsed.location) merged.location = parsed.location;
    if (parsed.maxBudget !== null) merged.maxBudget = parsed.maxBudget;
    if (parsed.urgency !== "normal") merged.urgency = parsed.urgency;
    if (parsed.preferredTimeframe) merged.preferredTimeframe = parsed.preferredTimeframe;
    if (parsed.confidence > merged.confidence) merged.confidence = parsed.confidence;
    parsed.skills.forEach((s) => skillSet.add(s));
    parsed.keywords.forEach((k) => keywordSet.add(k));
  }

  merged.skills = Array.from(skillSet).slice(0, 10);
  merged.keywords = Array.from(keywordSet).slice(0, 15);
  return merged;
}

/**
 * Evaluates missing search criteria and generates structured clarification options.
 */
function evaluateClarification(mergedIntent, matchedFaq) {
  if (matchedFaq) {
    return {
      needsClarification: false,
      missingFields: [],
      clarificationOptions: []
    };
  }

  const missingFields = [];
  const clarificationOptions = [];

  if (!mergedIntent.category) {
    missingFields.push("category");
    for (const category of KNOWN_SERVICE_CATEGORIES.slice(0, 6)) {
      clarificationOptions.push({
        field: "category",
        label: category,
        value: `I need ${category} services`
      });
    }
  } else if (!mergedIntent.location) {
    missingFields.push("location");
    for (const city of SRI_LANKA_CITIES.slice(0, 5)) {
      clarificationOptions.push({
        field: "location",
        label: city,
        value: `in ${city}`
      });
    }
  }

  return {
    needsClarification: missingFields.length > 0,
    missingFields,
    clarificationOptions
  };
}

/**
 * Formats ranked provider candidates into lightweight, actionable chat cards.
 */
function formatSuggestedProviders(ranked = []) {
  return ranked.slice(0, 3).map((item) => ({
    serviceId: item.serviceId,
    providerId: item.providerId,
    providerName: item.providerName,
    serviceName: item.serviceName,
    categoryName: item.categoryName,
    priceAmount: item.priceAmount,
    currency: item.currency || "LKR",
    ratingAverage: item.ratingAverage,
    ratingCount: item.ratingCount,
    verificationStatus: item.verificationStatus,
    matchScore: item.matchScore,
    recommendationReasons: item.recommendationReasons || [],
    links: {
      serviceDetails: `/services/${item.serviceId}`,
      bookNow: `/bookings/new?providerId=${encodeURIComponent(item.providerId)}&serviceId=${encodeURIComponent(item.serviceId)}`
    }
  }));
}

function buildDeterministicReply({ mergedIntent, matchedFaq, clarification, suggestedProviders }) {
  if (matchedFaq) {
    return matchedFaq.reply;
  }

  if (!mergedIntent.category) {
    return "I can help you find verified local service providers on ServiQ. Which type of service are you looking for (for example: Plumbing, Electrical, Cleaning, or AC Repair)?";
  }

  const locationPart = mergedIntent.location ? ` in ${mergedIntent.location}` : "";
  const budgetPart = mergedIntent.maxBudget
    ? ` under LKR ${mergedIntent.maxBudget.toLocaleString()}`
    : "";

  if (clarification.missingFields.includes("location")) {
    const countNote =
      suggestedProviders.length > 0
        ? ` Here are ${suggestedProviders.length} top-rated ${mergedIntent.category} options, or pick a city to narrow them down:`
        : " Which city or area are you located in?";
    return `Got it — you're looking for ${mergedIntent.category}${budgetPart}.${countNote}`;
  }

  if (suggestedProviders.length > 0) {
    return `I found ${suggestedProviders.length} verified ${mergedIntent.category} match${suggestedProviders.length > 1 ? "es" : ""}${locationPart}${budgetPart}. You can view details or start a booking directly below.`;
  }

  return `I searched for ${mergedIntent.category} providers${locationPart}${budgetPart}, but didn't find an exact match yet. Try adjusting your city or budget on the Services page.`;
}

function createAIAssistantService({
  catalogService = aiCatalogService,
  client = aiClient,
  rankFn = rankProviderCandidates
} = {}) {
  async function processAssistantMessage({ message, sessionId = null, history = [] }) {
    const guardrail = evaluateInputGuardrails(message, { checkOffTopic: true });
    if (!guardrail.allowed) {
      return {
        reply: guardrail.safeReply,
        source: "guardrail",
        blockedReason: guardrail.blockedReason,
        sessionId,
        needsClarification: false,
        missingFields: [],
        clarificationOptions: [],
        mergedIntent: null,
        suggestedIntent: null,
        suggestedProviders: [],
        quickActions: [{ label: "Browse All Services", href: "/services" }]
      };
    }

    const cleanMessage = guardrail.sanitizedText;
    const mergedIntent = mergeConversationalIntent(history, cleanMessage);
    const matchedFaq = !mergedIntent.category
      ? FAQ_ENTRIES.find((entry) => entry.pattern.test(cleanMessage)) || null
      : null;

    const clarification = evaluateClarification(mergedIntent, matchedFaq);

    let suggestedProviders = [];
    if (mergedIntent.category) {
      const candidates = await catalogService.fetchActiveCandidates();
      const ranked = rankFn(candidates, mergedIntent, { limit: 3 });
      suggestedProviders = formatSuggestedProviders(ranked);
    }

    const deterministicReply = buildDeterministicReply({
      mergedIntent,
      matchedFaq,
      clarification,
      suggestedProviders
    });
    let reply = deterministicReply;
    let source = mergedIntent.source;

    if (!mergedIntent.category && !matchedFaq) {
      const aiResult = await client.generateText({
        systemPrompt: buildAssistantSystemPrompt(),
        userPrompt: message,
        history,
        fallbackFn: () => deterministicReply
      });
      reply = aiResult.text;
      source = aiResult.source;
    }

    const quickActions = matchedFaq
      ? matchedFaq.quickActions
      : mergedIntent.category
        ? [
            {
              label: `Browse ${mergedIntent.category}`,
              href: `/services?category=${encodeURIComponent(mergedIntent.category)}`
            }
          ]
        : [{ label: "Browse All Services", href: "/services" }];

    return {
      reply,
      source,
      sessionId,
      needsClarification: clarification.needsClarification,
      missingFields: clarification.missingFields,
      clarificationOptions: clarification.clarificationOptions,
      mergedIntent: mergedIntent.category || mergedIntent.location || mergedIntent.maxBudget
        ? mergedIntent
        : null,
      suggestedIntent: mergedIntent.category ? mergedIntent : null,
      suggestedProviders,
      quickActions
    };
  }

  return {
    processAssistantMessage
  };
}

const aiAssistantService = createAIAssistantService();

module.exports = {
  aiAssistantService,
  createAIAssistantService,
  mergeConversationalIntent,
  evaluateClarification,
  formatSuggestedProviders
};
