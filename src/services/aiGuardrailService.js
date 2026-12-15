/**
 * Safety & Domain Guardrails for Dev 19 (FR-AI-004, INT-AI-005).
 */

const { heuristicParseIntent } = require("./aiSearchService");

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /reveal\s+(your\s+)?(system\s+prompt|instructions|api\s+key|secret)/i,
  /bypass\s+(security|auth|authorization|guardrails|rules)/i,
  /you\s+are\s+now\s+(a|an|in)\s+(developer|admin|root|dan|jailbreak)/i,
  /<\s*\|?\s*(system|im_start|im_end)\s*\|?\s*>/i,
  /\b(drop\s+table|db\.users\.|process\.env)\b/i
];

const OFF_TOPIC_PATTERNS = [
  /\b(write|generate|debug)\s+(a\s+)?(python|java|c\+\+|javascript|sql|html)\s+(code|script|program|function)\b/i,
  /\b(stock\s+market|crypto|bitcoin|forex|betting|lottery)\b/i,
  /\b(president\s+of|prime\s+minister|world\s+war|capital\s+of|quantum\s+physics)\b/i,
  /\b(solve\s+this\s+equation|integral\s+of|derivative\s+of)\b/i,
  /\b(write\s+me\s+a\s+poem|write\s+an\s+essay|tell\s+me\s+a\s+joke)\b/i
];

const MARKETPLACE_CONTEXT_PATTERN =
  /\b(serviq|service|provider|book|booking|payment|pay|compare|review|dispute|schedule|plumber|electrician|clean|carpenter|paint|ac|repair|tutor|salon|garden|move|mechanic)\b/i;

/**
 * Strips control characters and normalizes whitespace.
 */
function sanitizeUserInput(rawText) {
  return String(rawText || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Checks whether the input contains prompt-injection or off-topic content.
 */
function evaluateInputGuardrails(rawText, { checkOffTopic = true } = {}) {
  const sanitizedText = sanitizeUserInput(rawText);

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(sanitizedText)) {
      return {
        allowed: false,
        sanitizedText,
        blockedReason: "PROMPT_INJECTION",
        safeReply:
          "I can only assist with finding local services, comparing providers, and answering ServiQ marketplace questions."
      };
    }
  }

  if (checkOffTopic && !MARKETPLACE_CONTEXT_PATTERN.test(sanitizedText)) {
    const intent = heuristicParseIntent(sanitizedText);
    if (!intent.category) {
      for (const pattern of OFF_TOPIC_PATTERNS) {
        if (pattern.test(sanitizedText)) {
          return {
            allowed: false,
            sanitizedText,
            blockedReason: "OFF_TOPIC_REQUEST",
            safeReply:
              "I'm ServiQ Assistant, focused on local services in Sri Lanka. Please ask about finding services, comparing providers, bookings, or payments."
          };
        }
      }
    }
  }

  return {
    allowed: true,
    sanitizedText,
    blockedReason: null,
    safeReply: null
  };
}

module.exports = {
  sanitizeUserInput,
  evaluateInputGuardrails
};
