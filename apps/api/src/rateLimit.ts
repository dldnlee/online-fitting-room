export interface RateLimitOptions {
  /** Window length in ms. Default 60 000. */
  windowMs?: number;
  /** Requests per window for clients without a valid API key (counted per IP address). */
  anonymous?: number;
  /** Requests per window for clients with a valid API key (counted per key). */
  authenticated?: number;
  /** Most clients tracked at once; the oldest are dropped beyond this. Bounds memory. Default 10 000. */
  maxClients?: number;
}

/**
 * Defaults are generous on purpose: the demo UI sends a request per slider tick (~11/s while dragging).
 * Tune them for production with RATE_LIMIT_PER_MIN and RATE_LIMIT_KEY_PER_MIN.
 */
export const DEFAULT_RATE_LIMITS = {
  windowMs: 60_000,
  anonymous: 1_200,
  authenticated: 6_000,
  maxClients: 10_000,
} as const;

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  /** Requests left in the current window (0 once the limit is reached). */
  remaining: number;
  /** Whole seconds until the window ends and the count resets (at least 1). */
  resetSeconds: number;
}

interface Bucket {
  count: number;
  windowStart: number;
}

/**
 * Fixed-window counter per client, in memory.
 *
 * In-memory means each API instance counts on its own: behind N instances a client can make up to N x the
 * limit. Swap this class for a shared store (e.g. Redis) before running more than one instance and relying
 * on the limit being exact.
 *
 * Memory is bounded: expired buckets are swept once per window, and past `maxClients` the oldest bucket is
 * dropped. Dropping resets that client's count, which only happens when more than `maxClients` distinct
 * clients are active inside one window.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastSweep: number;

  constructor(
    private readonly windowMs: number,
    private readonly maxClients: number,
    private readonly now: () => number = Date.now,
  ) {
    this.lastSweep = now();
  }

  /** Count one request from `clientId` against `limit` requests per window. */
  hit(clientId: string, limit: number): RateLimitDecision {
    const now = this.now();
    this.sweep(now);

    let bucket = this.buckets.get(clientId);
    if (bucket === undefined || now - bucket.windowStart >= this.windowMs) {
      // Delete first so a restarted bucket moves to the end: insertion order then equals window-start order.
      this.buckets.delete(clientId);
      while (this.buckets.size >= this.maxClients) {
        const oldest = this.buckets.keys().next();
        if (oldest.done) break;
        this.buckets.delete(oldest.value);
      }
      bucket = { count: 0, windowStart: now };
      this.buckets.set(clientId, bucket);
    }

    bucket.count += 1;
    return {
      allowed: bucket.count <= limit,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      resetSeconds: Math.max(1, Math.ceil((bucket.windowStart + this.windowMs - now) / 1000)),
    };
  }

  /** Number of clients currently tracked (for tests and diagnostics). */
  get size(): number {
    return this.buckets.size;
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [id, bucket] of this.buckets) {
      if (now - bucket.windowStart >= this.windowMs) this.buckets.delete(id);
    }
  }
}
