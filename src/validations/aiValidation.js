const { z } = require("zod");

const URGENCY_LEVELS = ["low", "normal", "high", "urgent"];

/**
 * Validates incoming natural language search requests.
 */
const parseQuerySchema = z.object({
  query: z
    .string({ required_error: "Search query is required" })
    .trim()
    .min(2, "Search query must be at least 2 characters")
    .max(500, "Search query cannot exceed 500 characters"),
  location: z.string().trim().max(100).optional(),
  maxResults: z.coerce.number().int().min(1).max(25).default(10)
});

/**
 * Strict structured output schema for AI-extracted search intent.
 */
const extractedIntentSchema = z.object({
  category: z.string().trim().nullable().default(null),
  skills: z.array(z.string().trim()).max(10).default([]),
  location: z.string().trim().nullable().default(null),
  maxBudget: z.number().nonnegative().nullable().default(null),
  currency: z.string().trim().uppercase().default("LKR"),
  urgency: z.enum(URGENCY_LEVELS).default("normal"),
  preferredTimeframe: z.string().trim().nullable().default(null),
  keywords: z.array(z.string().trim()).max(15).default([]),
  confidence: z.number().min(0).max(1).default(0.5),
  source: z.enum(["ai", "heuristic"]).default("heuristic")
});

/**
 * Validates provider recommendation requests (supports raw query or pre-parsed intent).
 */
const recommendProvidersSchema = z
  .object({
    query: z.string().trim().min(2).max(500).optional(),
    intent: extractedIntentSchema.partial().optional(),
    limit: z.coerce.number().int().min(1).max(25).default(5)
  })
  .refine((data) => Boolean(data.query || data.intent), {
    message: "Either a search query or structured intent is required"
  });

/**
 * Validates conversational search/support assistant messages.
 */
const assistantMessageSchema = z.object({
  message: z
    .string({ required_error: "Message is required" })
    .trim()
    .min(1, "Message cannot be empty")
    .max(1000, "Message cannot exceed 1000 characters"),
  sessionId: z.string().trim().max(100).optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(1000)
      })
    )
    .max(20)
    .default([])
});

module.exports = {
  URGENCY_LEVELS,
  parseQuerySchema,
  extractedIntentSchema,
  recommendProvidersSchema,
  assistantMessageSchema
};
