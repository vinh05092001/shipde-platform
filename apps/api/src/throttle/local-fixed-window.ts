import type { QuotaBucket, QuotaResult } from '../auth/rate-limit.service';

const DEFAULT_MAX_KEYS = 10_000;

type Entry = { used: number; resetAt: number };

/**
 * A synchronous, instance-only fixed-window quota. Map insertion order is LRU; keys include their
 * window from the caller. Expired entries are discarded on lookup or reclaimed by eviction, with
 * no timers or full-map scans. Eviction can forget a cold budget during an extended outage.
 */
export class LocalFixedWindow {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly maxKeys = DEFAULT_MAX_KEYS) {
    if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) throw new RangeError('Invalid quota cap');
  }

  consume(buckets: QuotaBucket[], now: number): Exclude<QuotaResult, { unavailable: true }> {
    const windows = buckets.map(({ key, ttlMs }) => {
      const current = this.entries.get(key);
      if (current) {
        this.entries.delete(key);
        if (current.resetAt > now) {
          this.entries.set(key, current); // A denied hit is also an access.
          return current;
        }
      }
      return { used: 0, resetAt: now + ttlMs };
    });
    const denied = buckets.findIndex((bucket, i) => windows[i].used >= bucket.limit);
    if (denied !== -1) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((windows[denied].resetAt - now) / 1000)),
        key: buckets[denied].key,
      };
    }
    // No counters are charged when any bucket denies the request.
    for (const [i, { key }] of buckets.entries()) {
      const entry = windows[i];
      // A request's recent keys were already moved to the end above.
      if (!this.entries.has(key) && this.entries.size === this.maxKeys) {
        const oldest = this.entries.keys().next();
        if (!oldest.done) this.entries.delete(oldest.value);
      }
      entry.used += 1;
      this.entries.set(key, entry);
    }
    return { allowed: true };
  }

  clear(): void {
    this.entries.clear();
  }
}
