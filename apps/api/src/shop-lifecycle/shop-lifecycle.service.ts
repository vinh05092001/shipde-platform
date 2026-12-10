import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ShopLifecycleCommand, ShopLifecycleRecord } from '@shipde/contracts';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { isUuid } from '../audit-log/audit-log-query';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isMfaAssuranceFresh, isUserActiveStatus } from '../rbac/rbac.service';
import { inactivityThreshold } from '../session/session.service';
import {
  SHOP_LIFECYCLE_REASONS,
  SHOP_LIFECYCLE_STATES,
  type ShopLifecycle,
} from './shop-lifecycle.policy';

export type LifecycleOperator = {
  sessionId?: string;
  userId?: string;
  sessionTokenHash?: string;
};
type Live = Required<LifecycleOperator>;

export const LIFECYCLE_ACTION = 'shop.lifecycle_changed';
export const LIFECYCLE_ENTITY = 'shop_lifecycle';
const NOTE_MAX = 500;
const HISTORY_LIMIT = 20;

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền đổi trạng thái cửa hàng');
const missing = () => new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy cửa hàng');
const unavailable = () =>
  new CanonicalApiException(
    503,
    'SERVICE_UNAVAILABLE',
    'Chưa xử lý được trạng thái cửa hàng',
    true
  );

/**
 * D2: an active, shopless PLATFORM_ADMIN on a live MFA session. L13: a change also needs MFA
 * verified in the last 30 minutes, the FEAT-ADM-07 rule (403 MFA_FRESH_AUTH_REQUIRED).
 */
async function liveOperator(tx: Prisma.TransactionClient, actor: Live, write: boolean) {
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
  if (session.auth_assurance !== 'MFA' || !session.mfa_verified_at)
    throw new CanonicalApiException(
      403,
      'MFA_REQUIRED',
      'Cần xác thực hai yếu tố để xem hoặc đổi trạng thái cửa hàng',
      false,
      'Đăng nhập lại và xác thực hai yếu tố'
    );
  if (write && !isMfaAssuranceFresh(session.auth_assurance, session.mfa_verified_at))
    throw new CanonicalApiException(
      403,
      'MFA_FRESH_AUTH_REQUIRED',
      'Đổi trạng thái cửa hàng cần xác thực hai yếu tố trong 30 phút gần nhất',
      false,
      'Đăng nhập lại với xác thực hai yếu tố'
    );
}

/** The PUT body: exactly state, expected_version, reason and a 1–500 character note. */
export function parseLifecycleCommand(raw: unknown): ShopLifecycleCommand {
  const invalid = () =>
    new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Kiểm tra trạng thái, lý do, ghi chú và phiên bản'
    );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const body = raw as Record<string, unknown>;
  const keys = Object.keys(body).sort().join(',');
  if (keys !== 'expected_version,note,reason,state') throw invalid();
  const { state, expected_version, reason, note } = body;
  if (
    !SHOP_LIFECYCLE_STATES.includes(state as ShopLifecycle) ||
    !SHOP_LIFECYCLE_REASONS.includes(reason as (typeof SHOP_LIFECYCLE_REASONS)[number]) ||
    typeof expected_version !== 'number' ||
    !Number.isInteger(expected_version) ||
    expected_version < 0 ||
    expected_version > 2147483647 ||
    typeof note !== 'string' ||
    note.trim().length === 0 ||
    [...note.trim()].length > NOTE_MAX ||
    // REOPEN only ever returns a shop to ACTIVE.
    (reason === 'REOPEN' && state !== 'ACTIVE')
  )
    throw invalid();
  return {
    state: state as ShopLifecycleCommand['state'],
    expected_version,
    reason: reason as ShopLifecycleCommand['reason'],
    note: note.trim(),
  };
}

const text = (value: unknown) => (typeof value === 'string' ? value : null);
const field = (json: Prisma.JsonValue | null, key: string): unknown =>
  json && typeof json === 'object' && !Array.isArray(json) ? json[key] : undefined;

async function record(
  tx: Prisma.TransactionClient,
  shop: { id: string; name: string; lifecycle_state: string; lifecycle_version: number }
): Promise<ShopLifecycleRecord> {
  const rows = await tx.auditLog.findMany({
    where: {
      merchant_id: null,
      entity_type: LIFECYCLE_ENTITY,
      entity_id: { equals: shop.id, mode: 'insensitive' },
    },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: HISTORY_LIMIT,
    select: { user_id: true, old_value: true, new_value: true, reason: true, created_at: true },
  });
  const history = rows.map((row) => {
    const version = field(row.new_value, 'version');
    return {
      version: typeof version === 'number' ? version : 0,
      state: text(field(row.new_value, 'state')) as ShopLifecycle,
      previous_state: text(field(row.old_value, 'state')) as ShopLifecycle | null,
      reason: text(row.reason) as ShopLifecycleRecord['history'][number]['reason'],
      note: text(field(row.new_value, 'note')),
      actor_id: row.user_id,
      changed_at: row.created_at.toISOString(),
    };
  });
  return {
    merchant_id: shop.id,
    shop_name: shop.name,
    state: shop.lifecycle_state as ShopLifecycle,
    version: shop.lifecycle_version,
    history,
  };
}

@Injectable()
export class ShopLifecycleService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  execute(
    id: string,
    operator: LifecycleOperator,
    correlation_id: string,
    write?: { raw: unknown }
  ): Promise<ShopLifecycleRecord> {
    const { sessionId, userId, sessionTokenHash } = operator;
    if (!sessionId || !userId || !sessionTokenHash) return Promise.reject(sessionInvalid());
    const actor: Live = { sessionId, userId, sessionTokenHash };
    return this.db
      .$transaction(
        async (tx) => {
          // L13: a stale MFA session is refused here, before the body is read or anything locked.
          await liveOperator(tx, actor, Boolean(write));
          if (!isUuid(id)) throw missing();
          const command = write ? parseLifecycleCommand(write.raw) : undefined;
          if (command) {
            // D2: the row lock serialises writers; the operator is re-read under a share lock.
            await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${id}::uuid FOR UPDATE`;
            await tx.$queryRaw`SELECT s.id FROM device_sessions s JOIN users u ON u.id = s.user_id
              WHERE s.id = ${actor.sessionId}::uuid AND u.id = ${actor.userId}::uuid FOR SHARE OF s, u`;
            await liveOperator(tx, actor, true);
          }
          const shop = await tx.merchant.findUnique({
            where: { id },
            select: { id: true, name: true, lifecycle_state: true, lifecycle_version: true },
          });
          if (!shop) throw missing();
          if (!command) return record(tx, shop);
          if (shop.lifecycle_version !== command.expected_version)
            throw new CanonicalApiException(
              409,
              'VERSION_CONFLICT',
              'Trạng thái cửa hàng vừa được đổi. Tải lại rồi chọn lại.'
            );
          // A replay of the current state changes nothing and writes no history.
          if (shop.lifecycle_state === command.state) return record(tx, shop);
          const version = shop.lifecycle_version + 1;
          const updated = await tx.merchant.update({
            where: { id },
            data: {
              lifecycle_state: command.state,
              lifecycle_version: version,
              // Legacy readers (admin finance, entitlements) still compare lower(status) to 'active'.
              status: command.state.toLowerCase(),
            },
            select: { id: true, name: true, lifecycle_state: true, lifecycle_version: true },
          });
          await tx.auditLog.create({
            data: {
              merchant_id: null,
              user_id: actor.userId,
              actor: actor.userId,
              action: LIFECYCLE_ACTION,
              entity_type: LIFECYCLE_ENTITY,
              entity_id: shop.id,
              old_value: { state: shop.lifecycle_state, version: shop.lifecycle_version },
              new_value: { state: command.state, version, note: command.note, correlation_id },
              reason: command.reason,
            },
          });
          return record(tx, updated);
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
