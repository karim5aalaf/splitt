/**
 * Small in-memory sliding-window limiters (one API process). Behind several API processes,
 * move these counters to a shared store such as Redis.
 */
const registry = new Set();

export function createLimiter({ windowMs, max }) {
  const hits = new Map();
  const limiter = {
    /** Records one hit for `key`; false when the key is over its limit. */
    hit(key) {
      const t = Date.now();
      const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
      if (recent.length >= max) { hits.set(key, recent); return false; }
      recent.push(t);
      hits.set(key, recent);
      if (hits.size > 20_000) hits.delete(hits.keys().next().value);
      return true;
    },
    /** Seconds until the oldest hit leaves the window. */
    retryAfter(key) {
      const recent = hits.get(key) ?? [];
      return recent.length ? Math.max(1, Math.ceil((recent[0] + windowMs - Date.now()) / 1000)) : 0;
    },
    clear: () => hits.clear(),
  };
  registry.add(limiter);
  return limiter;
}

/** Fresh counters (each new app instance in tests starts clean). */
export function resetAllLimiters() {
  for (const l of registry) l.clear();
}
