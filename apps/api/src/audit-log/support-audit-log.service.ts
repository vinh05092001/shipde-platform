import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { authorizePlatformAdmin, type PlatformActor } from '../admin-jobs/admin-jobs.service';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isUuid, parseAuditLogQuery } from './audit-log-query';
import { readPage, type AuditLogPage } from './audit-log.service';

/** The audit action recorded in the shop's log for every page an operator is served (D11.5). */
export const SUPPORT_READ_ACTION = 'support_access.audit_log_read';

/** The consent row as locked for the read: only what the audit row needs. */
interface ConsentRow {
  id: string;
  purpose: string;
  expires_at: Date;
}

/** One answer for no grant, an expired or withdrawn grant, an unknown shop and a non-UUID ID (D11.3). */
export const supportAccessRequired = () =>
  new CanonicalApiException(
    403,
    'SUPPORT_ACCESS_REQUIRED',
    'Cửa hàng chưa cấp hoặc đã thu hồi quyền truy cập hỗ trợ',
    false
  );

/**
 * D11.4: the shop's active grant, read FOR SHARE. A withdrawal updates this row, so it waits for a
 * read in progress, and a read that waited for a withdrawal re-checks `revoked_at IS NULL` on the
 * committed row (READ COMMITTED) and finds nothing.
 */
export async function lockActiveConsent(
  tx: Prisma.TransactionClient,
  shop: string,
  now: Date
): Promise<ConsentRow | null> {
  const [row] = await tx.$queryRaw<ConsentRow[]>`
    SELECT id::text AS id, purpose, expires_at
      FROM support_access_grants
     WHERE merchant_id = ${shop}::uuid AND revoked_at IS NULL AND expires_at > ${now.toISOString()}::timestamptz
     ORDER BY granted_at DESC
     LIMIT 1
       FOR SHARE`;
  return row ?? null;
}

export interface SupportRead {
  merchantId: unknown;
  raw: Record<string, unknown>;
  correlationId: string;
}

/** FEAT-ADM-03 A3: a Ship Dễ operator reads one shop's audit log inside the shop's consent (D11). */
@Injectable()
export class SupportAuditLogService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(actor: PlatformActor, read: SupportRead): Promise<AuditLogPage> {
    return this.prisma.$transaction((tx) => readAsOperator(tx, actor, read, new Date()), {
      isolationLevel: 'ReadCommitted',
    });
  }
}

/**
 * Operator, then consent, then the query (a refused caller learns nothing about the parameters),
 * then the page, then one audit row in the shop's own log naming the grant that allowed it.
 */
export async function readAsOperator(
  tx: Prisma.TransactionClient,
  actor: PlatformActor,
  read: SupportRead,
  now: Date
): Promise<AuditLogPage> {
  await authorizePlatformAdmin(tx, actor);
  if (!isUuid(read.merchantId)) throw supportAccessRequired();
  const shop = read.merchantId.toLowerCase();
  const consent = await lockActiveConsent(tx, shop, now);
  if (!consent) throw supportAccessRequired();
  const page = await readPage(tx, shop, parseAuditLogQuery(read.raw));
  // FEAT-SEC-02 D6: a client-chosen correlation ID could carry a phone number, so only a UUID is kept.
  const correlation = isUuid(read.correlationId) ? read.correlationId : null;
  await tx.auditLog.create({
    data: {
      merchant_id: shop,
      user_id: actor.userId,
      actor: actor.userId,
      action: SUPPORT_READ_ACTION,
      entity_type: 'support_access_grant',
      entity_id: consent.id,
      new_value: {
        purpose: consent.purpose,
        expires_at: consent.expires_at.toISOString(),
        items: page.items.length,
        correlation_id: correlation,
      },
      reason: correlation ? `correlation_id:${correlation}` : null,
    },
  });
  return page;
}
