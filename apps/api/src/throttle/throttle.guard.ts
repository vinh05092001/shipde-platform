import { readSessionCredential } from '../session/session-cookie';
import { CanActivate, ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { formatStructuredLog } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { type QuotaBucket, RateLimitService } from '../auth/rate-limit.service';
import { resolveAccessTokenSecret, verifyAccessToken } from '../auth/token.util';
import type { ApiMetrics } from '../observability/api-metrics';
import { API_METRICS } from '../observability/observability.module';
import { LocalFixedWindow } from './local-fixed-window';
import { extractClientIp, ipRateLimitKey } from '../utils/ip.util';
import {
  DEFAULT_THROTTLE_POLICY,
  THROTTLE_BUCKET,
  THROTTLE_POLICY,
  THROTTLE_SKIP,
  type ThrottleBucketName,
  type ThrottlePolicy,
  type ThrottleRule,
} from './throttle.policy';

export interface Identity {
  ip: string;
  userId?: string;
  merchantId?: string;
}

/**
 * Global per-user / per-tenant / per-IP throttle (leak-scrape review P0-2), registered as APP_GUARD so
 * it runs before every controller guard. Identity comes from a signature-checked access token without
 * a database read; an invalid token is throttled by IP and then rejected by SessionGuard as before.
 *
 * Redis down: designated buckets answer 503. Other routes retain their quotas on this replica
 * until Redis recovers; the shared path is still tried first on every request.
 */
@Injectable()
export class ThrottleGuard implements CanActivate {
  private lastOutageLog = -Infinity;
  private readonly local = new LocalFixedWindow();

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Optional()
    @Inject(THROTTLE_POLICY)
    private readonly policy: ThrottlePolicy = DEFAULT_THROTTLE_POLICY,
    @Optional() @Inject(API_METRICS) private readonly metrics?: ApiMetrics
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(THROTTLE_SKIP, targets)) return true;
    const bucket = this.reflector.getAllAndOverride<ThrottleBucketName | undefined>(
      THROTTLE_BUCKET,
      targets
    );

    const req = context.switchToHttp().getRequest<Request>();
    const identity = this.identify(req);
    const quota = (at: number) => [
      ...throttleBuckets('default', this.policy.default, identity, at),
      ...(bucket ? throttleBuckets(bucket, this.policy.buckets[bucket], identity, at) : []),
    ];
    const now = Date.now();
    let result = await this.limits.consumeQuota(quota(now), now);
    const res = context.switchToHttp().getResponse<Response>();

    if ('unavailable' in result) {
      if (bucket && this.policy.failClosed.includes(bucket)) {
        res.setHeader('Retry-After', '30');
        throw new CanonicalApiException(
          503,
          'SERVICE_UNAVAILABLE',
          'Dịch vụ tạm thời gián đoạn. Vui lòng thử lại sau.',
          true,
          undefined,
          undefined,
          30
        );
      }
      // Redis may have timed out across a window boundary; compute the actual local window now.
      const fallbackAt = Date.now();
      this.metrics?.throttleFallback.inc();
      this.logOutage(fallbackAt);
      result = this.local.consume(quota(fallbackAt), fallbackAt);
    }
    if (result.allowed) return true;

    res.setHeader('Retry-After', String(result.retryAfterSeconds));
    throw new CanonicalApiException(
      429,
      'RATE_LIMITED',
      'Quá nhiều yêu cầu. Vui lòng thử lại sau.',
      true,
      `Vui lòng chờ ${result.retryAfterSeconds} giây trước khi thử lại`,
      undefined,
      result.retryAfterSeconds
    );
  }

  private identify(req: Request): Identity {
    // IPv6 clients are keyed by their /64, which one subscriber usually controls (review P2-3).
    const identity: Identity = { ip: ipRateLimitKey(extractClientIp(req)) };
    const { token } = readSessionCredential(req);
    if (!token?.startsWith('v1.')) return identity;
    try {
      const claims = verifyAccessToken(
        token,
        resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET)
      );
      identity.userId = claims.sub;
      identity.merchantId = claims.mid ?? undefined;
    } catch {
      // Unauthenticated for throttling purposes; the route's own guard rejects it.
    }
    return identity;
  }

  private logOutage(now: number) {
    if (now - this.lastOutageLog < 30_000) return;
    this.lastOutageLog = now;
    console.warn(
      formatStructuredLog({
        level: 'warn',
        service: 'api',
        message: 'Global throttle Redis unavailable; using instance-local quotas',
      })
    );
  }
}

/** Fixed-window counters for `rules` and `identity`; shared with the export quota in ExportsService. */
export function throttleBuckets(
  name: string,
  rules: ThrottleRule[],
  identity: Identity,
  now: number
): QuotaBucket[] {
  const out: QuotaBucket[] = [];
  for (const rule of rules) {
    let subject: string | undefined;
    // The default ip rule is for anonymous traffic only; a route ip rule (auth) always applies,
    // so a signed-in caller cannot bypass the per-IP auth budget (review P2-1).
    if (rule.scope === 'ip')
      subject = identity.userId && name === 'default' ? undefined : `ip:${identity.ip}`;
    else if (rule.scope === 'user')
      subject = identity.userId ? `user:${identity.userId}` : `ip:${identity.ip}`;
    else subject = identity.merchantId ? `tenant:${identity.merchantId}` : undefined;
    // Default anonymous traffic is covered by its ip rule; route rules always apply.
    if (!subject || (name === 'default' && rule.scope === 'user' && !identity.userId)) continue;

    const windowMs = rule.windowSeconds * 1000;
    const shifted = now + (rule.offsetMs ?? 0);
    const windowStart = Math.floor(shifted / windowMs);
    out.push({
      key: `throttle:${name}:${rule.scope}:${rule.windowSeconds}:${subject}:${windowStart}`,
      limit: rule.limit,
      ttlMs: (windowStart + 1) * windowMs - shifted,
    });
  }
  return out;
}
