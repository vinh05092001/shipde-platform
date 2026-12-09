import { Injectable, Inject } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ShopEntitlementCommand } from '@shipde/contracts';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { isUuid } from '../audit-log/audit-log-query';
import { PrismaService } from '../prisma/prisma.service';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { inactivityThreshold } from '../session/session.service';
import { CanonicalApiException } from './auth.service';
import { capability, effectiveAccess, unavailable } from './shop-entitlement';

export type Operator = {
  sessionId: string;
  userId: string;
  sessionTokenHash: string;
  correlationId?: string;
};
const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền quản lý báo cáo');

export async function liveOperator(tx: Prisma.TransactionClient, actor: Operator) {
  const now = new Date();
  const session = await tx.deviceSession.findFirst({
    where: {
      id: actor.sessionId,
      user_id: actor.userId,
      session_token_hash: actor.sessionTokenHash,
      is_revoked: false,
      revoked_at: null,
      status: 'ACTIVE',
      expires_at: { gt: now },
      last_active_at: { gt: inactivityThreshold(now) },
    },
    select: {
      merchant_id: true,
      user: { select: { merchant_id: true, role: true, status: true } },
    },
  });
  if (!session) throw sessionInvalid();
  if (
    session.merchant_id !== null ||
    session.user.merchant_id !== null ||
    session.user.role !== 'PLATFORM_ADMIN' ||
    !isUserActiveStatus(session.user.status)
  )
    throw forbidden();
}

function command(raw: unknown): ShopEntitlementCommand {
  const body = raw as Partial<ShopEntitlementCommand> | null;
  if (
    !body ||
    typeof body.enabled !== 'boolean' ||
    !Number.isInteger(body.expected_version) ||
    body.expected_version! < 0 ||
    body.expected_version! > 2147483647 ||
    !['SHOP_REQUEST', 'PLATFORM_REVIEW'].includes(body.reason ?? '') ||
    Object.keys(body).length !== 3
  )
    throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Kiểm tra lý do và phiên bản quyền');
  return body as ShopEntitlementCommand;
}

@Injectable()
export class ShopEntitlementsService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  execute(id: string, actor: Operator, correlation_id: string, write?: { raw: unknown }) {
    const missing = () => new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy cửa hàng');
    return this.db
      .$transaction(
        async (tx) => {
          await liveOperator(tx, actor);
          if (!isUuid(id)) throw missing();
          // READ COMMITTED lets a waiter observe its predecessor, including the first assignment.
          if (write) {
            await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${id}::uuid FOR UPDATE`;
            await tx.$queryRaw`SELECT s.id FROM device_sessions s JOIN users u ON u.id=s.user_id
          WHERE s.id=${actor.sessionId}::uuid AND u.id=${actor.userId}::uuid FOR SHARE OF s,u`;
            await liveOperator(tx, actor);
          }
          const shop = await tx.merchant.findUnique({
            where: { id },
            select: { id: true, name: true, status: true },
          });
          if (!shop) throw missing();
          // A paused shop keeps its assignment; the distinct code lets the console say why.
          if (shop.status.toLowerCase() !== 'active')
            throw new CanonicalApiException(403, 'SHOP_INACTIVE', 'Cửa hàng đang tạm dừng');
          const identity = { merchant_id: shop.id, shop_name: shop.name };
          const before = await effectiveAccess(tx, shop.id);
          if (!write) return { ...identity, ...before };
          const { enabled, expected_version, reason } = command(write.raw);
          if (before.version !== expected_version)
            throw new CanonicalApiException(
              409,
              'VERSION_CONFLICT',
              'Quyền đã đổi. Tải lại quyền.'
            );
          if (before.enabled === enabled) return { ...identity, ...before };
          const after = {
            capability_id: capability,
            enabled,
            source: 'explicit' as const,
            version: before.version + 1,
          };
          const key = { merchant_id: shop.id, capability_id: capability };
          await tx.shopEntitlement.upsert({
            where: { merchant_id_capability_id: key },
            create: { ...key, enabled, version: after.version },
            update: { enabled, version: after.version, updated_at: new Date() },
          });
          await tx.auditLog.create({
            data: {
              merchant_id: null,
              user_id: actor.userId,
              actor: actor.userId,
              action: 'shop.entitlement_changed',
              entity_type: 'shop_entitlement',
              entity_id: shop.id,
              old_value: before,
              new_value: { ...after, correlation_id },
              reason,
            },
          });
          return { ...identity, ...after };
        },
        {
          isolationLevel: write
            ? Prisma.TransactionIsolationLevel.ReadCommitted
            : Prisma.TransactionIsolationLevel.RepeatableRead,
        }
      )
      .catch((err: unknown) => {
        if (err instanceof CanonicalApiException) throw err;
        throw unavailable();
      });
  }
}
