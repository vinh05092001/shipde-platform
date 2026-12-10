import { SetMetadata } from '@nestjs/common';

/**
 * Global API throttle budgets (leak-scrape review P0-2).
 *
 * Every request is counted against the caller's identity: user id and merchant id when it carries a
 * valid access token, otherwise the client IP (see utils/ip.util.ts). Routes can add a stricter named
 * bucket on top of the default one. Windows are fixed and aligned to the clock; `offsetMs` shifts the
 * day boundary to Asia/Ho_Chi_Minh for the daily export quota.
 */
export type ThrottleScope = 'ip' | 'user' | 'tenant';

export interface ThrottleRule {
  scope: ThrottleScope;
  limit: number;
  windowSeconds: number;
  offsetMs?: number;
}

export type ThrottleBucketName = 'auth' | 'list' | 'export' | 'admin' | 'bulk' | 'finance-write';

export interface ThrottlePolicy {
  /** Applied to every non-exempt request. `ip` rules apply only to anonymous requests. */
  default: ThrottleRule[];
  buckets: Record<ThrottleBucketName, ThrottleRule[]>;
  /** Buckets that deny with 503 when Redis is configured but unusable. Others use local quotas. */
  failClosed: ThrottleBucketName[];
  /**
   * Daily export quota per shop. Counted by ExportsService only after the export is authorized, so
   * an unauthorized member or a revoked session cannot use up the shop's quota (review P2-2).
   */
  exportTenantDaily: ThrottleRule;
}

const VN_DAY_OFFSET_MS = 7 * 3600_000;

export const DEFAULT_THROTTLE_POLICY: ThrottlePolicy = {
  default: [
    { scope: 'ip', limit: 300, windowSeconds: 60 },
    { scope: 'user', limit: 120, windowSeconds: 60 },
    { scope: 'tenant', limit: 600, windowSeconds: 60 },
  ],
  buckets: {
    // Every /auth/* route, per client IP, on top of each route's own BR-AUTH limits.
    auth: [{ scope: 'ip', limit: 30, windowSeconds: 60 }],
    // List, search and tracking reads.
    list: [{ scope: 'user', limit: 60, windowSeconds: 60 }],
    // Export creation: per user per hour (the daily shop quota is exportTenantDaily).
    export: [{ scope: 'user', limit: 10, windowSeconds: 3600 }],
    // Platform admin aggregate reads (overview, finance).
    admin: [{ scope: 'user', limit: 20, windowSeconds: 60 }],
    // Outage classification only: preserve the existing default budgets when Redis is healthy.
    bulk: [],
    'finance-write': [],
  },
  failClosed: ['auth', 'export', 'bulk', 'finance-write'],
  exportTenantDaily: {
    scope: 'tenant',
    limit: 50,
    windowSeconds: 86_400,
    offsetMs: VN_DAY_OFFSET_MS,
  },
};

/**
 * Test runs share one loopback client and one fixture user across hundreds of requests, so an app
 * configured with NODE_ENV=test multiplies every budget. Specs of the throttle itself inject
 * DEFAULT_THROTTLE_POLICY explicitly. Defensive (review P2-6): the multiplier is refused whenever
 * the process itself runs with NODE_ENV=production or a production-only setting is present
 * (CARRIER_MODE=live), whatever the injected config says.
 */
export function resolveThrottlePolicy(
  config: { NODE_ENV?: string; CARRIER_MODE?: string } | undefined,
  env: NodeJS.ProcessEnv = process.env
): ThrottlePolicy {
  const productionSignal =
    env.NODE_ENV === 'production' || config?.CARRIER_MODE === 'live' || env.CARRIER_MODE === 'live';
  if (config?.NODE_ENV !== 'test' || productionSignal) return DEFAULT_THROTTLE_POLICY;
  const scale = (rules: ThrottleRule[]) => rules.map((r) => ({ ...r, limit: r.limit * 1000 }));
  return {
    ...DEFAULT_THROTTLE_POLICY,
    exportTenantDaily: scale([DEFAULT_THROTTLE_POLICY.exportTenantDaily])[0],
    default: scale(DEFAULT_THROTTLE_POLICY.default),
    buckets: Object.fromEntries(
      Object.entries(DEFAULT_THROTTLE_POLICY.buckets).map(([name, rules]) => [name, scale(rules)])
    ) as ThrottlePolicy['buckets'],
  };
}

export const THROTTLE_POLICY = Symbol('THROTTLE_POLICY');
export const THROTTLE_BUCKET = 'shipde:throttle-bucket';
export const THROTTLE_SKIP = 'shipde:throttle-skip';

/** Adds a stricter named budget to a controller or handler. */
export const ThrottleBucket = (name: ThrottleBucketName) => SetMetadata(THROTTLE_BUCKET, name);

/** Exempts health probes and routes with their own limiter (carrier webhooks). */
export const SkipThrottle = () => SetMetadata(THROTTLE_SKIP, true);
