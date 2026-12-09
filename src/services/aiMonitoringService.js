const mongoose = require("mongoose");
const AuditLog = require("../models/AuditLog");
const { AUDIT_EVENT_TYPES, AUDIT_OUTCOMES } = require("../constants/enums");
const { getAIConfig } = require("../config/aiConfig");
const { aiQueryCache } = require("./aiCacheService");

function canPersistAuditLog(auditLogModel) {
  if (!auditLogModel) return false;
  if (auditLogModel === AuditLog && mongoose.connection?.readyState !== 1) {
    return false;
  }
  return true;
}

function createAIMonitoringService({
  auditLogModel = AuditLog,
  cache = aiQueryCache,
  configProvider = getAIConfig
} = {}) {
  const counters = {
    totalRequests: 0,
    aiRequests: 0,
    fallbackRequests: 0,
    cacheHits: 0,
    blockedRequests: 0,
    errorCount: 0,
    totalLatencyMs: 0
  };
  const recentEvents = [];
  const MAX_RECENT_EVENTS = 50;

  async function recordAIOperation({
    action,
    resourceType = "AISearch",
    outcome = AUDIT_OUTCOMES.SUCCESS,
    latencyMs = 0,
    source = "heuristic",
    fallbackUsed = false,
    cacheHit = false,
    blockedReason = null,
    errorReference = null,
    actor = null,
    reqMeta = {}
  }) {
    counters.totalRequests += 1;
    counters.totalLatencyMs += Math.max(0, Number(latencyMs) || 0);

    if (source === "ai") counters.aiRequests += 1;
    if (fallbackUsed) counters.fallbackRequests += 1;
    if (cacheHit) counters.cacheHits += 1;
    if (outcome === AUDIT_OUTCOMES.DENIED) counters.blockedRequests += 1;
    if (outcome === AUDIT_OUTCOMES.FAILURE) counters.errorCount += 1;

    const eventSnapshot = {
      action,
      resourceType,
      outcome,
      latencyMs: Math.round(latencyMs),
      source,
      fallbackUsed,
      cacheHit,
      blockedReason,
      errorReference,
      loggedAt: new Date().toISOString()
    };

    recentEvents.unshift(eventSnapshot);
    if (recentEvents.length > MAX_RECENT_EVENTS) {
      recentEvents.pop();
    }

    try {
      if (canPersistAuditLog(auditLogModel) && typeof auditLogModel.create === "function") {
        await auditLogModel.create({
          actor_id: actor?._id || null,
          actor_role: actor?.user_role || null,
          event_type: AUDIT_EVENT_TYPES.AI_OPERATIONAL,
          action,
          resource_type: resourceType,
          outcome,
          new_state: {
            latencyMs: Math.round(latencyMs),
            source,
            fallbackUsed,
            cacheHit,
            blockedReason
          },
          error_reference: errorReference,
          ip_address: reqMeta.ipAddress || null,
          user_agent: reqMeta.userAgent || null
        });
      }
    } catch {
      // Operational audit persistence must never break live user requests
    }
  }

  async function getMonitoringSummary() {
    const config = configProvider();
    const total = counters.totalRequests;
    const fallbackRate = total > 0 ? Number((counters.fallbackRequests / total).toFixed(3)) : 0;
    const errorRate = total > 0 ? Number((counters.errorCount / total).toFixed(3)) : 0;
    const averageLatencyMs =
      total > 0 ? Number((counters.totalLatencyMs / total).toFixed(1)) : 0;

    let persistedLogs = [];
    try {
      if (canPersistAuditLog(auditLogModel) && typeof auditLogModel.find === "function") {
        const query = auditLogModel.find({ event_type: AUDIT_EVENT_TYPES.AI_OPERATIONAL });
        if (typeof query.sort === "function") query.sort({ logged_at: -1 });
        if (typeof query.limit === "function") query.limit(20);
        const docs = typeof query.lean === "function" ? await query.lean() : await query;
        if (Array.isArray(docs)) {
          persistedLogs = docs;
        }
      }
    } catch {
      persistedLogs = [];
    }

    return {
      status: errorRate > 0.25 ? "degraded" : "healthy",
      activeProvider: config.activeProvider,
      model: config.model,
      metrics: {
        totalRequests: counters.totalRequests,
        aiRequests: counters.aiRequests,
        fallbackRequests: counters.fallbackRequests,
        fallbackRate,
        cacheHits: counters.cacheHits,
        blockedRequests: counters.blockedRequests,
        errorCount: counters.errorCount,
        errorRate,
        averageLatencyMs
      },
      cache: cache.getStats(),
      recentEvents: recentEvents.slice(0, 20),
      auditLogsCount: persistedLogs.length
    };
  }

  return {
    recordAIOperation,
    getMonitoringSummary
  };
}

const aiMonitoringService = createAIMonitoringService();

module.exports = {
  aiMonitoringService,
  createAIMonitoringService
};
