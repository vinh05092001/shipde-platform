import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import type { Prisma } from '@prisma/client';
import { authorizePlatformAdmin, sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isUuid } from './support-access.input';

/** D10: one audit row per request a Ship Dễ operator makes under a shop's support grant. */
export const SUPPORT_REQUEST_ACTION = 'support_access.request';
export const SUPPORT_REQUEST_OUTCOMES = ['ADMITTED', 'DENIED_READ_ONLY'] as const;
export type SupportRequestOutcome = (typeof SUPPORT_REQUEST_OUTCOMES)[number];

/** Reads; every other method writes and needs a READ_WRITE grant (D9). */
const REQUIRED_PURPOSE = Symbol('support-purpose');
export const RequireCarrierGrant = () => SetMetadata(REQUIRED_PURPOSE, 'CARRIER_CONNECTION');
const READ_METHODS = new Set(['GET', 'HEAD']);
export const SUPPORT_REQUEST_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
/** A route template is the declared Nest path: letters, digits, `/`, `:`, `-`, `_` and `.` only. */
export const SAFE_ROUTE_TEMPLATE = /^\/[A-Za-z0-9/:_.-]{0,199}$/;

export interface SupportGrantRow {
  id: string;
  purpose: string;
  scope: string;
}

export interface SupportRequest {
  actor: { userId: string; sessionId: string };
  merchantId: unknown;
  method: string;
  routeTemplate: string;
  correlationId: unknown;
  requiredPurpose?: string;
}

export const supportAccessRequired = () =>
  new CanonicalApiException(
    403,
    'SUPPORT_ACCESS_REQUIRED',
    'Cửa hàng chưa cấp hoặc đã thu hồi quyền truy cập hỗ trợ',
    false
  );

export const supportReadOnly = () =>
  new CanonicalApiException(
    403,
    'SUPPORT_READ_ONLY',
    'Quyền truy cập hỗ trợ của cửa hàng chỉ cho phép xem dữ liệu',
    false
  );

const firstPath = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : Array.isArray(value) && typeof value[0] === 'string'
      ? value[0]
      : '';

/**
 * The declared route, never the request URL: the URL can carry a phone number or an order code in
 * its query or path, the template only names the parameters. Anything unexpected becomes `unknown`.
 */
export function routeTemplateOf(controllerPath: unknown, handlerPath: unknown): string {
  const joined = `/${firstPath(controllerPath)}/${firstPath(handlerPath)}`
    .replace(/\/{2,}/g, '/')
    .replace(/(.)\/$/, '$1');
  return SAFE_ROUTE_TEMPLATE.test(joined) ? joined : 'unknown';
}

export const normalizeMethod = (method: unknown): string => {
  const upper = typeof method === 'string' ? method.toUpperCase() : '';
  return (SUPPORT_REQUEST_METHODS as readonly string[]).includes(upper) ? upper : 'OTHER';
};

/** D9: the live grant for the shop, locked FOR SHARE so a withdrawal waits for this request's row. */
async function lockLiveGrant(tx: Prisma.TransactionClient, shop: string, now: Date) {
  const [row] = await tx.$queryRaw<SupportGrantRow[]>`
    SELECT id::text AS id, purpose, scope
      FROM support_access_grants
     WHERE merchant_id = ${shop}::uuid AND revoked_at IS NULL AND expires_at > ${now.toISOString()}::timestamptz
     ORDER BY granted_at DESC
     LIMIT 1
       FOR SHARE`;
  return row ?? null;
}

/**
 * Operator, then the grant, then scope, then one audit row in the shop's own log. A write under a
 * READ_ONLY grant is refused, and the refusal is recorded too: the transaction commits the
 * DENIED_READ_ONLY row and the caller throws afterwards. Bodies, query strings and parameter
 * values never reach the row (D10).
 */
export async function enterSupportGrant(
  tx: Prisma.TransactionClient,
  request: SupportRequest,
  now: Date
): Promise<{ grant: SupportGrantRow; outcome: SupportRequestOutcome }> {
  await authorizePlatformAdmin(tx, request.actor);
  if (!isUuid(request.merchantId)) throw supportAccessRequired();
  const shop = request.merchantId.toLowerCase();
  const grant = await lockLiveGrant(tx, shop, now);
  if (!grant || (request.requiredPurpose && grant.purpose !== request.requiredPurpose))
    throw supportAccessRequired();
  const method = normalizeMethod(request.method);
  const outcome: SupportRequestOutcome =
    READ_METHODS.has(method) || grant.scope === 'READ_WRITE' ? 'ADMITTED' : 'DENIED_READ_ONLY';
  const correlation = isUuid(request.correlationId) ? request.correlationId : null;
  const route = SAFE_ROUTE_TEMPLATE.test(request.routeTemplate) ? request.routeTemplate : 'unknown';
  await tx.auditLog.create({
    data: {
      merchant_id: shop,
      user_id: request.actor.userId,
      actor: request.actor.userId,
      action: SUPPORT_REQUEST_ACTION,
      entity_type: 'support_access_grant',
      entity_id: grant.id,
      new_value: {
        support_grant_id: grant.id,
        method,
        route_template: route,
        scope: grant.scope === 'READ_WRITE' ? 'READ_WRITE' : 'READ_ONLY',
        outcome,
        correlation_id: correlation,
      },
      reason: correlation ? `correlation_id:${correlation}` : null,
    },
  });
  return { grant, outcome };
}

type GuardRequest = {
  method?: string;
  params?: Record<string, unknown>;
  userId?: string;
  sessionId?: string;
  correlationId?: unknown;
  supportGrant?: SupportGrantRow;
};

/**
 * FEAT-SEC-02 C1: put after SessionGuard on every Ship Dễ support route that acts on
 * `:merchantId`. It is the single place a support request is admitted, scoped and audited.
 */
@Injectable()
export class SupportGrantGuard implements CanActivate {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<GuardRequest>();
    if (!req.userId || !req.sessionId) throw sessionInvalid();
    const request: SupportRequest = {
      actor: { userId: req.userId, sessionId: req.sessionId },
      merchantId: req.params?.merchantId,
      method: req.method ?? '',
      routeTemplate: routeTemplateOf(
        Reflect.getMetadata(PATH_METADATA, context.getClass()),
        Reflect.getMetadata(PATH_METADATA, context.getHandler())
      ),
      correlationId: req.correlationId,
      requiredPurpose: Reflect.getMetadata(REQUIRED_PURPOSE, context.getClass()),
    };
    const { grant, outcome } = await this.db.$transaction(
      (tx) => enterSupportGrant(tx, request, new Date()),
      { isolationLevel: 'ReadCommitted' }
    );
    if (outcome === 'DENIED_READ_ONLY') throw supportReadOnly();
    req.supportGrant = grant;
    return true;
  }
}
