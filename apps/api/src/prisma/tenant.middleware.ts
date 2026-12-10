import type { NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { runWithTenant } from './tenant-context';
import { resolveAccessTokenSecret, verifyAccessToken } from '../auth/token.util';

/**
 * TASK-AI-154: establishes the per-request tenant context (AsyncLocalStorage)
 * consumed by the tenant RLS Prisma extension.
 *
 * NestJS runs global middleware before guards, so the tenant cannot be read
 * from `req.merchantId` here (the SessionGuard attaches it later in the
 * pipeline). The tenant is therefore derived from the `mid` claim of the
 * access token and accepted only when the token signature verifies with this
 * service's signing secret — the same verification the SessionGuard performs
 * on every merchant route. This middleware authorizes nothing: session
 * lookup, revocation and role checks remain the SessionGuard's
 * responsibility, and it still runs after this middleware.
 *
 * Requests without a verified merchant claim (public routes, platform
 * operators, invalid or expired tokens) run without a tenant context. The
 * money policies deny unscoped access on the API runtime connection. The SessionGuard
 * still rejects unauthenticated merchant routes before any handler can run.
 *
 * The entire downstream pipeline (guards, interceptors, controller) executes
 * as continuations of the async context established here, so
 * `getTenantId()` returns the request's merchant for the duration of the
 * request.
 */
export class TenantMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    const tenantId = extractVerifiedMerchantId(req);
    // Always start a fresh scope, including for a request without a usable tenant.
    runWithTenant(tenantId ?? undefined, next);
  }
}

function extractVerifiedMerchantId(req: Request): string | null {
  const authHeader = req.headers['authorization'];
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken.startsWith('v1.')) {
    return null;
  }
  try {
    const claims = verifyAccessToken(
      rawToken,
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET)
    );
    if (
      claims.scope !== 'setup' &&
      typeof claims.mid === 'string' &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(claims.mid)
    ) {
      return claims.mid;
    }
  } catch {
    // Unverifiable token: no tenant context. The SessionGuard rejects the
    // request before any handler can run.
  }
  return null;
}
