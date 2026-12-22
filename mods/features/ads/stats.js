import { getAdblockStats } from "../../core/runtimeState.js";

/**
 * Counters for the ad filters. They are always kept (cheap, read from the console
 * as window.__AXOTUBE__.adblockStats).
 */
export function bump(key, n) {
  try {
    if (typeof window === "undefined") return;
    const stats = typeof getAdblockStats === "function" ? getAdblockStats() : (window.__AXOTUBE__ && window.__AXOTUBE__.adblockStats) || {};
    stats[key] = (stats[key] || 0) + (n === undefined ? 1 : n);
  } catch (err) {
    // Counters must never break a filter.
  }
}
