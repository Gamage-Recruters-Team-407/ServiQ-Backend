/**
 * TTL-based in-memory response cache for Dev 19 (CON-002).
 */

function createAICache({ ttlMs = 5 * 60 * 1000, maxEntries = 200 } = {}) {
  const store = new Map();
  let hits = 0;
  let misses = 0;

  function normalizeKey(key) {
    return String(key || "").trim().toLowerCase();
  }

  function get(key) {
    const normalized = normalizeKey(key);
    const entry = store.get(normalized);
    if (!entry) {
      misses += 1;
      return null;
    }

    if (entry.expiresAt <= Date.now()) {
      store.delete(normalized);
      misses += 1;
      return null;
    }

    hits += 1;
    return entry.value;
  }

  function set(key, value) {
    const normalized = normalizeKey(key);
    if (!normalized) return;

    if (store.size >= maxEntries && !store.has(normalized)) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) {
        store.delete(oldestKey);
      }
    }

    store.set(normalized, {
      value,
      expiresAt: Date.now() + ttlMs
    });
  }

  function clear() {
    store.clear();
    hits = 0;
    misses = 0;
  }

  function getStats() {
    const total = hits + misses;
    return {
      size: store.size,
      maxEntries,
      ttlMs,
      hits,
      misses,
      hitRate: total > 0 ? Number((hits / total).toFixed(3)) : 0
    };
  }

  return {
    get,
    set,
    clear,
    getStats
  };
}

const aiQueryCache = createAICache();

module.exports = {
  aiQueryCache,
  createAICache
};
