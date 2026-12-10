import { Prisma } from '@prisma/client';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { isUuid } from '../audit-log/audit-log-query';
import type { PrismaService } from '../prisma/prisma.service';
import { isMfaAssuranceFresh, isUserActiveStatus } from '../rbac/rbac.service';
import { inactivityThreshold } from '../session/session.service';
import { CanonicalApiException } from './auth.service';
import { unavailable } from './shop-entitlement';

export type Operator = {
  sessionId: string;
  userId: string;
  sessionTokenHash: string;
  correlationId?: string;
};

export type ShopIdentity = { merchant_id: string; shop_name: string };

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền quản lý báo cáo');

const freshMfaRequired = (message: string) =>
  new CanonicalApiException(
    403,
    'MFA_FRESH_AUTH_REQUIRED',
    message,
    false,
    'Đăng nhập lại với xác thực hai yếu tố'
  );

/**
 * D2: only a live, shopless, active PLATFORM_ADMIN session may read or change a shop's grants.
 * L7: a change (`fresh`) also needs MFA verified in the last 30 minutes, the FEAT-ADM-07 rule
 * (403 MFA_FRESH_AUTH_REQUIRED). Reads keep the guard's MFA-session rule.
 */
export async function liveOperator(
  tx: Prisma.TransactionClient,
  actor: Operator,
  fresh = false,
  freshMfaMessage = 'Đổi quyền dùng hoặc hạn mức cần xác thực hai yếu tố trong 30 phút gần nhất'
) {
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
      auth_assurance: true,
      mfa_verified_at: true,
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
  if (fresh && !isMfaAssuranceFresh(session.auth_assurance, session.mfa_verified_at))
    throw freshMfaRequired(freshMfaMessage);
}

export const REASONS = ['SHOP_REQUEST', 'PLATFORM_REVIEW', 'TRIAL'] as const;
export type Reason = (typeof REASONS)[number];

export function invalid(message: string) {
  return new CanonicalApiException(400, 'VALIDATION_ERROR', message);
}

/** D2: a reason code and a free-text note of 1 to 500 characters. */
export function reasonAndNote(body: Record<string, unknown>): { reason: Reason; note: string } {
  const { reason, note } = body;
  if (typeof reason !== 'string' || !(REASONS as readonly string[]).includes(reason))
    throw invalid('Chọn lý do thay đổi');
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length < 1 || text.length > 500) throw invalid('Ghi chú cần từ 1 đến 500 ký tự');
  return { reason: reason as Reason, note: text };
}

export function expectedVersion(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 2147483647)
    throw invalid('Kiểm tra phiên bản');
  return value as number;
}

/**
 * Runs one admin read or write against a shop: operator check (fresh MFA for writes), then (for writes) a lock on the
 * shop row and a re-check of the operator under share locks, then the shop must be active.
 * Reads use one repeatable-read snapshot; writes use READ COMMITTED so a waiter sees its
 * predecessor's commit. Unexpected failures are a retryable 503.
 */
export function withAdminShop<T>(
  db: PrismaService,
  id: string,
  actor: Operator,
  write: boolean,
  run: (tx: Prisma.TransactionClient, shop: ShopIdentity) => Promise<T>
): Promise<T> {
  const missing = () => new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy cửa hàng');
  return db
    .$transaction(
      async (tx) => {
        // L7: a stale MFA session is refused here, before any lock, body read or write.
        await liveOperator(tx, actor, write);
        if (!isUuid(id)) throw missing();
        if (write) {
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${id}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT s.id FROM device_sessions s JOIN users u ON u.id=s.user_id
          WHERE s.id=${actor.sessionId}::uuid AND u.id=${actor.userId}::uuid FOR SHARE OF s,u`;
          await liveOperator(tx, actor, true);
        }
        const shop = await tx.merchant.findUnique({
          where: { id },
          select: { id: true, name: true, status: true },
        });
        if (!shop) throw missing();
        // A paused shop keeps its assignment; the distinct code lets the console say why.
        if (shop.status.toLowerCase() !== 'active')
          throw new CanonicalApiException(403, 'SHOP_INACTIVE', 'Cửa hàng đang tạm dừng');
        return run(tx, { merchant_id: shop.id, shop_name: shop.name });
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
