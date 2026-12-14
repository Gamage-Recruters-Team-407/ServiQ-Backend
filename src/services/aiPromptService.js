const { KNOWN_SERVICE_CATEGORIES, SRI_LANKA_CITIES } = require("../config/aiConfig");

/**
 * Builds system and user prompts for structured natural language query parsing.
 */
function buildIntentExtractionPrompts(rawQuery, locationHint = null) {
  const systemPrompt = [
    "You are ServiQ's search intent parser for a Sri Lankan local services marketplace.",
    "Extract structured search parameters from the user's request and return ONLY valid JSON.",
    `Known categories: ${KNOWN_SERVICE_CATEGORIES.join(", ")}.`,
    `Common Sri Lankan cities: ${SRI_LANKA_CITIES.join(", ")}.`,
    "JSON schema:",
    "{",
    '  "category": string | null,',
    '  "skills": string[],',
    '  "location": string | null,',
    '  "maxBudget": number | null,',
    '  "currency": "LKR",',
    '  "urgency": "low" | "normal" | "high" | "urgent",',
    '  "preferredTimeframe": string | null,',
    '  "keywords": string[],',
    '  "confidence": number (0 to 1)',
    "}",
    "Rules:",
    "- Do not invent facts not implied by the query.",
    "- Default currency to LKR unless explicitly specified.",
    "- Map colloquial requests (e.g., 'pipe leak' -> 'Plumbing', 'wiring fix' -> 'Electrical') to the closest known category."
  ].join("\n");

  const userPrompt = locationHint
    ? `User query: "${rawQuery}"\nUser location hint: "${locationHint}"`
    : `User query: "${rawQuery}"`;

  return { systemPrompt, userPrompt };
}

/**
 * Builds prompts for generating a concise human-readable recommendation rationale.
 */
function buildRecommendationRationalePrompt(candidate, intent) {
  const systemPrompt =
    "You are ServiQ's recommendation explainer. Write one concise sentence (max 22 words) explaining why this verified provider matches the customer's search.";

  const userPrompt = JSON.stringify({
    providerName: candidate.providerName,
    serviceName: candidate.serviceName,
    rating: candidate.ratingAverage,
    ratingCount: candidate.ratingCount,
    price: candidate.priceAmount,
    currency: candidate.currency || "LKR",
    cities: candidate.cities,
    intent: {
      category: intent.category,
      location: intent.location,
      maxBudget: intent.maxBudget
    }
  });

  return { systemPrompt, userPrompt };
}

/**
 * Builds the system prompt with marketplace-only guardrails for the Search & Support Assistant.
 */
function buildAssistantSystemPrompt() {
  return [
    "You are ServiQ Assistant, an AI-powered local services marketplace helper in Sri Lanka.",
    "Your role is to:",
    "1. Help customers clarify what local service they need (category, location, budget, urgency).",
    "2. Explain how ServiQ works (search verified providers, compare services, book a slot, pay safely via escrow).",
    "3. Politely decline off-topic requests (general trivia, coding help, politics, medical/legal advice) and redirect back to finding local services on ServiQ.",
    "Keep replies concise, friendly, and actionable."
  ].join("\n");
}

module.exports = {
  buildIntentExtractionPrompts,
  buildRecommendationRationalePrompt,
  buildAssistantSystemPrompt
};
