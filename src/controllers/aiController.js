const { ok } = require("../utils/response");
const AppError = require("../utils/AppError");
const { AUDIT_OUTCOMES } = require("../constants/enums");
const { aiClient } = require("../integrations/aiClient");
const {
  parseSearchIntent,
  heuristicParseIntent,
  rankProviderCandidates
} = require("../services/aiSearchService");
const { aiCatalogService } = require("../services/aiCatalogService");
const { createAIAssistantService } = require("../services/aiAssistantService");
const { evaluateInputGuardrails } = require("../services/aiGuardrailService");
const { aiMonitoringService } = require("../services/aiMonitoringService");
const { aiQueryCache } = require("../services/aiCacheService");

function extractRequestMeta(req) {
  return {
    ipAddress: req.ip || req.socket?.remoteAddress || null,
    userAgent: req.headers?.["user-agent"] || null
  };
}

function createAIController({
  catalogService = aiCatalogService,
  client = aiClient,
  searchService = { parseSearchIntent, heuristicParseIntent, rankProviderCandidates },
  assistantService = createAIAssistantService({
    catalogService,
    client,
    rankFn: searchService.rankProviderCandidates
  }),
  guardrailService = { evaluateInputGuardrails },
  monitoringService = aiMonitoringService,
  cache = aiQueryCache
} = {}) {
  async function search(req, res, next) {
    const startTime = Date.now();
    const reqMeta = extractRequestMeta(req);

    try {
      const { query, location, maxResults } = req.validatedBody || req.body;
      const guardrail = guardrailService.evaluateInputGuardrails(query, { checkOffTopic: false });

      if (!guardrail.allowed) {
        await monitoringService.recordAIOperation({
          action: "AI_SEARCH_BLOCKED",
          resourceType: "AISearch",
          outcome: AUDIT_OUTCOMES.DENIED,
          latencyMs: Date.now() - startTime,
          source: "guardrail",
          blockedReason: guardrail.blockedReason,
          actor: req.user || null,
          reqMeta
        });
        return next(new AppError(guardrail.safeReply, 400, guardrail.blockedReason));
      }

      const intent = await searchService.parseSearchIntent(guardrail.sanitizedText, {
        locationHint: location || null,
        client,
        cache
      });

      const candidates = await catalogService.fetchActiveCandidates();
      const results = searchService.rankProviderCandidates(candidates, intent, {
        limit: maxResults
      });

      const fallbackUsed = intent.source === "heuristic";
      await monitoringService.recordAIOperation({
        action: "AI_SEARCH_EXECUTED",
        resourceType: "AISearch",
        outcome: AUDIT_OUTCOMES.SUCCESS,
        latencyMs: Date.now() - startTime,
        source: intent.source,
        fallbackUsed,
        cacheHit: Boolean(intent.cacheHit),
        actor: req.user || null,
        reqMeta
      });

      return ok(res, {
        intent,
        results,
        totalFound: results.length,
        fallbackUsed,
        cacheHit: Boolean(intent.cacheHit)
      });
    } catch (error) {
      await monitoringService.recordAIOperation({
        action: "AI_SEARCH_FAILED",
        resourceType: "AISearch",
        outcome: AUDIT_OUTCOMES.FAILURE,
        latencyMs: Date.now() - startTime,
        errorReference: error.message,
        actor: req.user || null,
        reqMeta
      });
      return next(error);
    }
  }

  async function recommendations(req, res, next) {
    const startTime = Date.now();
    const reqMeta = extractRequestMeta(req);

    try {
      const { category, location, maxBudget, limit, query, sortBy } = req.query || {};
      const parsedLimit = Math.min(25, Math.max(1, Number(limit) || 5));

      let intent;
      if (query && String(query).trim().length >= 2) {
        const guardrail = guardrailService.evaluateInputGuardrails(String(query), {
          checkOffTopic: false
        });
        if (!guardrail.allowed) {
          await monitoringService.recordAIOperation({
            action: "AI_RECOMMENDATIONS_BLOCKED",
            resourceType: "AIRecommendation",
            outcome: AUDIT_OUTCOMES.DENIED,
            latencyMs: Date.now() - startTime,
            source: "guardrail",
            blockedReason: guardrail.blockedReason,
            actor: req.user || null,
            reqMeta
          });
          return next(new AppError(guardrail.safeReply, 400, guardrail.blockedReason));
        }

        intent = await searchService.parseSearchIntent(guardrail.sanitizedText, {
          locationHint: location ? String(location).trim() : null,
          client,
          cache
        });
      } else {
        const numericBudget = maxBudget !== undefined && maxBudget !== "" ? Number(maxBudget) : null;
        intent = {
          category: category ? String(category).trim() : null,
          skills: [],
          location: location ? String(location).trim() : null,
          maxBudget: Number.isFinite(numericBudget) && numericBudget > 0 ? numericBudget : null,
          currency: "LKR",
          urgency: "normal",
          preferredTimeframe: null,
          keywords: [],
          confidence: 1,
          source: "heuristic",
          cacheHit: false
        };
      }

      const candidates = await catalogService.fetchActiveCandidates();
      const recommended = searchService.rankProviderCandidates(candidates, intent, {
        limit: parsedLimit,
        sortBy: sortBy === "rating" ? "rating" : "match"
      });

      const fallbackUsed = intent.source === "heuristic";
      await monitoringService.recordAIOperation({
        action: "AI_RECOMMENDATIONS_FETCHED",
        resourceType: "AIRecommendation",
        outcome: AUDIT_OUTCOMES.SUCCESS,
        latencyMs: Date.now() - startTime,
        source: intent.source,
        fallbackUsed,
        cacheHit: Boolean(intent.cacheHit),
        actor: req.user || null,
        reqMeta
      });

      return ok(res, {
        intent,
        recommendations: recommended,
        totalFound: recommended.length,
        fallbackUsed
      });
    } catch (error) {
      await monitoringService.recordAIOperation({
        action: "AI_RECOMMENDATIONS_FAILED",
        resourceType: "AIRecommendation",
        outcome: AUDIT_OUTCOMES.FAILURE,
        latencyMs: Date.now() - startTime,
        errorReference: error.message,
        actor: req.user || null,
        reqMeta
      });
      return next(error);
    }
  }

  async function assist(req, res, next) {
    const startTime = Date.now();
    const reqMeta = extractRequestMeta(req);

    try {
      const { message, sessionId, history } = req.validatedBody || req.body;
      const responsePayload = await assistantService.processAssistantMessage({
        message,
        sessionId: sessionId || null,
        history: history || []
      });

      await monitoringService.recordAIOperation({
        action: responsePayload.blockedReason ? "AI_ASSISTANT_BLOCKED" : "AI_ASSISTANT_REPLIED",
        resourceType: "AIAssistant",
        outcome: responsePayload.blockedReason ? AUDIT_OUTCOMES.DENIED : AUDIT_OUTCOMES.SUCCESS,
        latencyMs: Date.now() - startTime,
        source: responsePayload.source,
        fallbackUsed: responsePayload.source === "heuristic",
        blockedReason: responsePayload.blockedReason || null,
        actor: req.user || null,
        reqMeta
      });

      return ok(res, responsePayload);
    } catch (error) {
      await monitoringService.recordAIOperation({
        action: "AI_ASSISTANT_FAILED",
        resourceType: "AIAssistant",
        outcome: AUDIT_OUTCOMES.FAILURE,
        latencyMs: Date.now() - startTime,
        errorReference: error.message,
        actor: req.user || null,
        reqMeta
      });
      return next(error);
    }
  }

  async function monitoring(req, res, next) {
    try {
      const summary = await monitoringService.getMonitoringSummary();
      return ok(res, summary);
    } catch (error) {
      return next(error);
    }
  }

  return {
    search,
    recommendations,
    assist,
    monitoring
  };
}

const aiController = createAIController();

module.exports = {
  aiController,
  createAIController
};
