const {
  SRI_LANKA_CITIES,
  getAIConfig
} = require("../config/aiConfig");
const { aiClient } = require("../integrations/aiClient");
const { buildIntentExtractionPrompts } = require("./aiPromptService");
const { aiQueryCache } = require("./aiCacheService");
const { extractedIntentSchema } = require("../validations/aiValidation");
const {
  PROVIDER_VERIFICATION_STATUSES,
  PROVIDER_ACCOUNT_STATUSES
} = require("../constants/enums");

const CATEGORY_KEYWORD_MAP = [
  { category: "Plumbing", keywords: ["plumber", "plumbing", "pipe", "leak", "tap", "drain", "sink", "toilet", "water"] },
  { category: "Electrical", keywords: ["electrician", "electrical", "wiring", "circuit", "breaker", "socket", "switch", "light"] },
  { category: "Cleaning", keywords: ["clean", "cleaning", "cleaner", "maid", "housekeeping", "deep clean", "sofa", "carpet"] },
  { category: "Carpentry", keywords: ["carpenter", "carpentry", "wood", "furniture", "door", "cabinet", "shelf"] },
  { category: "Painting", keywords: ["paint", "painter", "painting", "wall", "waterproofing"] },
  { category: "AC & Appliance Repair", keywords: ["ac", "air conditioner", "fridge", "refrigerator", "washing machine", "appliance", "microwave"] },
  { category: "Gardening & Landscaping", keywords: ["garden", "gardening", "lawn", "landscaping", "tree", "grass"] },
  { category: "Moving & Delivery", keywords: ["move", "moving", "mover", "delivery", "relocation", "transport", "truck"] },
  { category: "Auto Care", keywords: ["car", "auto", "mechanic", "vehicle", "wash", "detailing", "tyre"] },
  { category: "IT & Tech Support", keywords: ["computer", "laptop", "pc", "wifi", "network", "cctv", "printer", "tech"] },
  { category: "Beauty & Wellness", keywords: ["salon", "hair", "makeup", "facial", "massage", "bridal", "beauty"] },
  { category: "Tutoring", keywords: ["tutor", "tutoring", "tuition", "math", "science", "english", "class"] }
];

const CATEGORY_ALIAS_GROUPS = [
  [
    "AC & Appliance Repair",
    "AC Repair",
    "Air Conditioning",
    "AC Servicing",
    "Appliance Repair",
    "Appliance Services"
  ]
];

const STOP_WORDS = new Set([
  "i", "need", "a", "an", "the", "in", "at", "on", "for", "to", "with", "near",
  "under", "below", "less", "than", "max", "budget", "lkr", "rs", "please",
  "find", "me", "someone", "who", "can", "help", "fix", "service", "around"
]);

function normalizeCategoryName(category) {
  return String(category || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function areCategoryAliases(categoryA, categoryB) {
  const normalizedA = normalizeCategoryName(categoryA);
  const normalizedB = normalizeCategoryName(categoryB);
  return CATEGORY_ALIAS_GROUPS.some((group) => {
    const aliases = group.map(normalizeCategoryName);
    return aliases.includes(normalizedA) && aliases.includes(normalizedB);
  });
}

/**
 * Deterministic local parser for natural language queries (fallback when external AI is unavailable).
 */
function heuristicParseIntent(rawQuery, locationHint = null) {
  const normalized = String(rawQuery || "").trim();
  const lower = normalized.toLowerCase();

  let matchedCategory = null;
  let bestKeywordHits = 0;
  const matchedSkills = [];

  for (const entry of CATEGORY_KEYWORD_MAP) {
    let hits = 0;
    for (const kw of entry.keywords) {
      const regex = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      if (regex.test(lower)) {
        hits += 1;
        matchedSkills.push(kw);
      }
    }
    if (hits > bestKeywordHits) {
      bestKeywordHits = hits;
      matchedCategory = entry.category;
    }
  }

  let matchedLocation = locationHint || null;
  if (!matchedLocation) {
    for (const city of SRI_LANKA_CITIES) {
      const regex = new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      if (regex.test(lower)) {
        matchedLocation = city;
        break;
      }
    }
  }

  let maxBudget = null;
  const budgetPatterns = [
    /(?:under|below|less\s+than|max|budget|within)\s*(?:lkr|rs\.?)?\s*([\d,]+)/i,
    /(?:lkr|rs\.?)\s*([\d,]+)/i,
    /([\d,]+)\s*(?:lkr|rs\.?)/i
  ];
  for (const pattern of budgetPatterns) {
    const match = lower.match(pattern);
    if (match && match[1]) {
      const numeric = Number(match[1].replace(/,/g, ""));
      if (Number.isFinite(numeric) && numeric > 0) {
        maxBudget = numeric;
        break;
      }
    }
  }

  let urgency = "normal";
  if (/\b(urgent|urgently|emergency|asap|immediately|right now)\b/i.test(lower)) {
    urgency = "urgent";
  } else if (/\b(today|tomorrow|soon|quick|quickly|this week)\b/i.test(lower)) {
    urgency = "high";
  }

  let preferredTimeframe = null;
  const timeframeMatch = lower.match(/\b(today|tomorrow|this weekend|next week|morning|afternoon|evening)\b/i);
  if (timeframeMatch) {
    preferredTimeframe = timeframeMatch[1].toLowerCase();
  }

  const tokens = lower
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token) && !/^\d+$/.test(token));

  const keywords = Array.from(new Set(tokens)).slice(0, 15);
  const confidence = matchedCategory ? Math.min(0.95, 0.55 + bestKeywordHits * 0.12) : 0.35;

  return extractedIntentSchema.parse({
    category: matchedCategory,
    skills: Array.from(new Set(matchedSkills)).slice(0, 10),
    location: matchedLocation,
    maxBudget,
    currency: "LKR",
    urgency,
    preferredTimeframe,
    keywords,
    confidence: Number(confidence.toFixed(2)),
    source: "heuristic"
  });
}

/**
 * Parses a natural language search query into a validated intent object using AI with heuristic fallback
 * and TTL caching.
 */
async function parseSearchIntent(
  rawQuery,
  { locationHint = null, client = aiClient, cache = aiQueryCache } = {}
) {
  const cacheKey = `${String(rawQuery || "").trim().toLowerCase()}::${String(locationHint || "").trim().toLowerCase()}`;
  if (cache) {
    const cached = cache.get(cacheKey);
    if (cached) {
      return { ...cached, cacheHit: true };
    }
  }

  const { systemPrompt, userPrompt } = buildIntentExtractionPrompts(rawQuery, locationHint);

  const result = await client.generateStructuredJSON({
    systemPrompt,
    userPrompt,
    fallbackFn: () => heuristicParseIntent(rawQuery, locationHint)
  });

  const parsed = extractedIntentSchema.safeParse({
    ...result.data,
    source: result.source
  });

  const finalIntent = parsed.success ? parsed.data : heuristicParseIntent(rawQuery, locationHint);
  if (cache) {
    cache.set(cacheKey, finalIntent);
  }

  return { ...finalIntent, cacheHit: false };
}

/**
 * Computes a normalized multi-factor match score (0 to ~1.08) for a service/provider candidate.
 */
function scoreProviderCandidate(candidate, intent = {}, config = getAIConfig()) {
  const weights = config.scoringWeights;
  const reasons = [];

  // 1. Category Match
  let categoryScore = 0;
  const candidateCategory = (candidate.categoryName || "").toLowerCase();
  const targetCategory = (intent.category || "").toLowerCase();
  if (targetCategory && candidateCategory) {
    if (candidateCategory === targetCategory) {
      categoryScore = 1;
      reasons.push(`Matches ${candidate.categoryName} category`);
    } else if (candidateCategory.includes(targetCategory) || targetCategory.includes(candidateCategory)) {
      categoryScore = 0.75;
      reasons.push(`Related to ${candidate.categoryName}`);
    } else if (areCategoryAliases(candidate.categoryName, intent.category)) {
      categoryScore = 1;
      reasons.push(`Matches ${candidate.categoryName} category`);
    }
  } else if (!targetCategory) {
    categoryScore = 0.5;
  }

  // 2. Skill & Keyword Match
  const searchableText = [
    candidate.serviceName,
    candidate.serviceDescription,
    ...(candidate.skills || [])
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  const searchTerms = Array.from(
    new Set([...(intent.skills || []), ...(intent.keywords || [])].map((t) => String(t).toLowerCase()))
  ).filter(Boolean);

  let skillScore = 0;
  if (searchTerms.length > 0 && searchableText) {
    const matchedTerms = searchTerms.filter((term) => searchableText.includes(term));
    skillScore = matchedTerms.length / searchTerms.length;
    if (matchedTerms.length > 0) {
      reasons.push(`Matches skills: ${matchedTerms.slice(0, 3).join(", ")}`);
    }
  } else if (searchTerms.length === 0) {
    skillScore = 0.5;
  }

  // 3. Rating Score (Bayesian smoothed so a single 5-star review doesn't outrank many high reviews)
  const ratingAvg = Math.min(5, Math.max(0, Number(candidate.ratingAverage) || 0));
  const ratingCount = Math.max(0, Number(candidate.ratingCount) || 0);
  const priorMean = 3.5;
  const smoothingFactor = 5;
  const smoothedRating =
    (ratingAvg * ratingCount + priorMean * smoothingFactor) / (ratingCount + smoothingFactor);
  const ratingScore = smoothedRating / 5;
  if (ratingAvg >= 4.5 && ratingCount >= 3) {
    reasons.push(`Highly rated (${ratingAvg.toFixed(1)}/5 from ${ratingCount} reviews)`);
  }

  // 4. Price Fit
  let priceScore = 0.7;
  const priceAmount = Number(candidate.priceAmount);
  const maxBudget = Number(intent.maxBudget);
  if (Number.isFinite(maxBudget) && maxBudget > 0 && Number.isFinite(priceAmount) && priceAmount >= 0) {
    if (priceAmount <= maxBudget) {
      priceScore = 1;
      reasons.push(`Within your ${intent.currency || "LKR"} ${maxBudget.toLocaleString()} budget`);
    } else if (priceAmount <= maxBudget * 1.25) {
      priceScore = 0.5;
    } else if (priceAmount <= maxBudget * 1.5) {
      priceScore = 0.2;
    } else {
      priceScore = 0;
    }
  }

  // 5. Proximity / Coverage Match
  let proximityScore = 0.4;
  const targetLocation = (intent.location || "").trim().toLowerCase();
  const coverageLocations = [
    ...(candidate.cities || []),
    ...(candidate.regions || []),
    ...(candidate.supportedLocations || [])
  ].map((loc) => String(loc).toLowerCase());

  if (targetLocation) {
    const exactOrPartial = coverageLocations.some(
      (loc) => loc === targetLocation || loc.includes(targetLocation) || targetLocation.includes(loc)
    );
    if (exactOrPartial) {
      proximityScore = 1;
      reasons.push(`Serves ${intent.location}`);
    } else {
      proximityScore = 0;
    }
  }

  // 6. Verification Bonus
  const isVerified = candidate.verificationStatus === PROVIDER_VERIFICATION_STATUSES.VERIFIED;
  const verifiedBonus = isVerified ? config.verifiedBonus : 0;
  if (isVerified) {
    reasons.push("Verified ServiQ provider");
  }

  const weightedScore =
    categoryScore * weights.categoryMatch +
    skillScore * weights.skillMatch +
    ratingScore * weights.rating +
    priceScore * weights.priceFit +
    proximityScore * weights.proximity +
    verifiedBonus;

  return {
    totalScore: Number(weightedScore.toFixed(4)),
    breakdown: {
      categoryScore: Number(categoryScore.toFixed(3)),
      skillScore: Number(skillScore.toFixed(3)),
      ratingScore: Number(ratingScore.toFixed(3)),
      priceScore: Number(priceScore.toFixed(3)),
      proximityScore: Number(proximityScore.toFixed(3)),
      verifiedBonus
    },
    reasons
  };
}

/**
 * Filters eligible providers, scores them against parsed intent, and returns top ranked matches.
 */
function rankProviderCandidates(
  candidates = [],
  intent = {},
  { limit, sortBy = "match", config = getAIConfig() } = {}
) {
  const maxItems = Math.min(config.maxRecommendations, Math.max(1, limit || config.maxRecommendations));
  const hasCategoryIntent = Boolean(String(intent.category || "").trim());
  const hasLocationIntent = Boolean(String(intent.location || "").trim());
  const maxBudget = Number(intent.maxBudget);
  const hasBudgetIntent = Number.isFinite(maxBudget) && maxBudget > 0;

  const eligible = candidates.filter((candidate) => {
    if (
      candidate.accountStatus &&
      candidate.accountStatus !== PROVIDER_ACCOUNT_STATUSES.ACTIVE
    ) {
      return false;
    }
    return true;
  });

  const scored = eligible.map((candidate) => {
    const scoring = scoreProviderCandidate(candidate, intent, config);
    return {
      ...candidate,
      matchScore: scoring.totalScore,
      scoreBreakdown: scoring.breakdown,
      recommendationReasons: scoring.reasons
    };
  }).filter((candidate) => {
    const candidatePrice = Number(candidate.priceAmount);

    return (
      (!hasCategoryIntent || candidate.scoreBreakdown.categoryScore > 0) &&
      (!hasLocationIntent || candidate.scoreBreakdown.proximityScore > 0) &&
      (!hasBudgetIntent ||
        (Number.isFinite(candidatePrice) && candidatePrice <= maxBudget))
    );
  });

  if (sortBy === "rating") {
    scored.sort((a, b) => {
      if ((b.ratingAverage || 0) !== (a.ratingAverage || 0)) {
        return (b.ratingAverage || 0) - (a.ratingAverage || 0);
      }
      return (b.ratingCount || 0) - (a.ratingCount || 0);
    });
  } else {
    scored.sort((a, b) => {
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      if ((b.ratingAverage || 0) !== (a.ratingAverage || 0)) {
        return (b.ratingAverage || 0) - (a.ratingAverage || 0);
      }
      return (b.ratingCount || 0) - (a.ratingCount || 0);
    });
  }

  return scored.slice(0, maxItems);
}

module.exports = {
  heuristicParseIntent,
  parseSearchIntent,
  scoreProviderCandidate,
  rankProviderCandidates
};
