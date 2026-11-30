const { AI_PROVIDERS, getAIConfig } = require("../config/aiConfig");

/**
 * Extracts raw JSON from model output, stripping optional markdown code fences.
 */
function parseJsonResponse(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("Empty AI response");
  }

  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  return JSON.parse(candidate);
}

/**
 * Invokes Google Gemini generateContent REST API using native fetch.
 */
async function callGemini({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  history = [],
  expectJson = false,
  timeoutMs = 8000,
  fetchImpl = fetch
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const contents = [
      ...history.map((msg) => ({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: msg.content }]
      })),
      { role: "user", parts: [{ text: userPrompt }] }
    ];

    const body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: expectJson ? 0.1 : 0.4,
        ...(expectJson ? { responseMimeType: "application/json" } : {})
      }
    };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`Gemini API responded with status ${response.status}`);
    }

    const payload = await response.json();
    const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new Error("Gemini API returned empty candidate text");
    }

    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Invokes OpenAI-compatible chat completions REST API using native fetch.
 */
async function callOpenAI({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  history = [],
  expectJson = false,
  timeoutMs = 8000,
  fetchImpl = fetch
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const messages = [
      { role: "system", content: systemPrompt },
      ...history.map((msg) => ({
        role: msg.role === "assistant" ? "assistant" : "user",
        content: msg.content
      })),
      { role: "user", content: userPrompt }
    ];

    const body = {
      model: model.startsWith("gemini") ? "gpt-4o-mini" : model,
      messages,
      temperature: expectJson ? 0.1 : 0.4,
      ...(expectJson ? { response_format: { type: "json_object" } } : {})
    };

    const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`OpenAI API responded with status ${response.status}`);
    }

    const payload = await response.json();
    const text = payload?.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error("OpenAI API returned empty message content");
    }

    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Creates an AI client adapter with automatic deterministic fallback.
 */
function createAIClient({ configProvider = getAIConfig, fetchImpl = fetch } = {}) {
  async function invokeProvider({ systemPrompt, userPrompt, history = [], expectJson = false }) {
    const config = configProvider();

    if (config.activeProvider === AI_PROVIDERS.GEMINI) {
      return callGemini({
        apiKey: config.geminiApiKey,
        model: config.model,
        systemPrompt,
        userPrompt,
        history,
        expectJson,
        timeoutMs: config.timeoutMs,
        fetchImpl
      });
    }

    if (config.activeProvider === AI_PROVIDERS.OPENAI) {
      return callOpenAI({
        apiKey: config.openaiApiKey,
        model: config.model,
        systemPrompt,
        userPrompt,
        history,
        expectJson,
        timeoutMs: config.timeoutMs,
        fetchImpl
      });
    }

    throw new Error("NO_EXTERNAL_AI_PROVIDER");
  }

  async function generateStructuredJSON({ systemPrompt, userPrompt, fallbackFn }) {
    try {
      const rawText = await invokeProvider({
        systemPrompt,
        userPrompt,
        expectJson: true
      });
      const parsed = parseJsonResponse(rawText);
      return { data: parsed, source: "ai" };
    } catch (error) {
      if (typeof fallbackFn === "function") {
        return { data: fallbackFn(error), source: "heuristic" };
      }
      throw error;
    }
  }

  async function generateText({ systemPrompt, userPrompt, history = [], fallbackFn }) {
    try {
      const text = await invokeProvider({
        systemPrompt,
        userPrompt,
        history,
        expectJson: false
      });
      return { text: text.trim(), source: "ai" };
    } catch (error) {
      if (typeof fallbackFn === "function") {
        return { text: fallbackFn(error), source: "heuristic" };
      }
      throw error;
    }
  }

  return {
    generateStructuredJSON,
    generateText
  };
}

const aiClient = createAIClient();

module.exports = {
  aiClient,
  createAIClient,
  parseJsonResponse
};
