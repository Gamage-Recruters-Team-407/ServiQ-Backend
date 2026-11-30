/**
 * Central AI configuration and provider recommendation scoring weights for Dev 19.
 */

const AI_PROVIDERS = {
  GEMINI: "gemini",
  OPENAI: "openai",
  HEURISTIC: "heuristic"
};

const DEFAULT_SCORING_WEIGHTS = Object.freeze({
  categoryMatch: 0.30,
  skillMatch: 0.25,
  rating: 0.20,
  priceFit: 0.15,
  proximity: 0.10
});

const VERIFIED_PROVIDER_BONUS = 0.08;

const KNOWN_SERVICE_CATEGORIES = Object.freeze([
  "Plumbing",
  "Electrical",
  "Cleaning",
  "Carpentry",
  "Painting",
  "AC & Appliance Repair",
  "Gardening & Landscaping",
  "Moving & Delivery",
  "Auto Care",
  "IT & Tech Support",
  "Beauty & Wellness",
  "Tutoring"
]);

const SRI_LANKA_CITIES = Object.freeze([
  "Colombo",
  "Dehiwala",
  "Mount Lavinia",
  "Moratuwa",
  "Negombo",
  "Kandy",
  "Galle",
  "Matara",
  "Kurunegala",
  "Gampaha",
  "Nugegoda",
  "Maharagama",
  "Battaramulla",
  "Kotte",
  "Anuradhapura",
  "Jaffna",
  "Ratnapura",
  "Badulla",
  "Kalutara",
  "Panadura"
]);

function getAIConfig() {
  const requestedProvider = (process.env.AI_PROVIDER || AI_PROVIDERS.GEMINI).toLowerCase();
  const geminiApiKey = process.env.GEMINI_API_KEY || "";
  const openaiApiKey = process.env.OPENAI_API_KEY || "";

  let activeProvider = AI_PROVIDERS.HEURISTIC;
  if (requestedProvider === AI_PROVIDERS.GEMINI && geminiApiKey) {
    activeProvider = AI_PROVIDERS.GEMINI;
  } else if (requestedProvider === AI_PROVIDERS.OPENAI && openaiApiKey) {
    activeProvider = AI_PROVIDERS.OPENAI;
  } else if (geminiApiKey) {
    activeProvider = AI_PROVIDERS.GEMINI;
  } else if (openaiApiKey) {
    activeProvider = AI_PROVIDERS.OPENAI;
  }

  return {
    requestedProvider,
    activeProvider,
    geminiApiKey,
    openaiApiKey,
    model: process.env.AI_MODEL || "gemini-2.0-flash",
    timeoutMs: Math.max(1000, Number(process.env.AI_TIMEOUT_MS) || 8000),
    maxRecommendations: Math.min(25, Math.max(1, Number(process.env.AI_MAX_RECOMMENDATIONS) || 10)),
    scoringWeights: DEFAULT_SCORING_WEIGHTS,
    verifiedBonus: VERIFIED_PROVIDER_BONUS
  };
}

module.exports = {
  AI_PROVIDERS,
  DEFAULT_SCORING_WEIGHTS,
  VERIFIED_PROVIDER_BONUS,
  KNOWN_SERVICE_CATEGORIES,
  SRI_LANKA_CITIES,
  getAIConfig
};
