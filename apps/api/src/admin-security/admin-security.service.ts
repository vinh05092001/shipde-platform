import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isMfaAssuranceFresh, isUserActiveStatus } from '../rbac/rbac.service';
import { SessionService, inactivityThreshold } from '../session/session.service';
import { resetMfaFactors } from '../users/mfa-factor-reset';
import {
  isUuid,
  type ChangeControl,
  type RevokeCommand,
  type SettingsCommand,
} from './admin-security.input';

/** The platform operator as AdminAuthGuard left it on the request. */
export type Operator = {
  userId: string;
  sessionId: string;
  sessionTokenHash: string;
  clientIp?: string;
};

type Tx = Prisma.TransactionClient;

/** At most this many shop users are listed; the page says when there are more. */
export const USER_LIST_LIMIT = 200;

const sessionInvalid = () =>
  new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );
const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Chỉ quản trị viên nền tảng được thao tác bảo mật');
const mfaRequired = () =>
  new CanonicalApiException(
    403,
    'MFA_FRESH_AUTH_REQUIRED',
    'Thao tác bảo mật yêu cầu phiên quản trị đã xác thực MFA',
    false,
    'Vui lòng đăng nhập lại với xác thực hai yếu tố'
  );
const shopMissing = () => new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy cửa hàng');
const userMissing = () =>
  new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy người dùng trong cửa hàng');
const unavailable = () =>
  new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Không thể xử lý thao tác bảo mật', true);

/**
 * D2: the caller is an active, shopless PLATFORM_ADMIN whose own session passed MFA recently.
 * Read inside the transaction so a revocation or suspension that committed first wins.
 */
export async function assertOperator(tx: Tx, actor: Operator) {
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
  if (!isMfaAssuranceFresh(session.auth_assurance, session.mfa_verified_at)) throw mfaRequired();
}

@Injectable()
export class AdminSecurityService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SessionService) private readonly sessions: SessionService
  ) {}

  private run<T>(work: (tx: Tx) => Promise<T>, write: boolean): Promise<T> {
    return this.db
      .$transaction(work, {
        isolationLevel: write
          ? Prisma.TransactionIsolationLevel.ReadCommitted
          : Prisma.TransactionIsolationLevel.RepeatableRead,
      })
      .catch((err: unknown) => {
        if (err instanceof CanonicalApiException) throw err;
        throw unavailable();
      });
  }

  /** Lock the shop and the operator's authority before accepting the supplied version. */
  private async lockShop(tx: Tx, merchantId: string, actor: Operator, expected: number) {
    await assertOperator(tx, actor);
    if (!isUuid(merchantId)) throw shopMissing();
    // Security writes change non-key columns. Let MFA challenge/session foreign keys take
    // KEY SHARE even when their user row is already locked; policy reads still take SHARE.
    const rows = await tx.$queryRaw<{ security_version: number }[]>`
      SELECT security_version FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
    if (rows.length === 0) throw shopMissing();
    // Keep the existing user-before-session order. Share locks allow concurrent authorized
    // reads and serialize the action with a role/status change or session revocation.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM device_sessions WHERE id = ${actor.sessionId}::uuid
      AND user_id = ${actor.userId}::uuid FOR SHARE`;
    await assertOperator(tx, actor);
    if (rows[0].security_version !== expected)
      throw new CanonicalApiException(
        409,
        'VERSION_CONFLICT',
        'Cài đặt bảo mật đã đổi. Tải lại trang.'
      );
    return expected + 1;
  }

  private async view(tx: Tx, merchantId: string) {
    const shop = await tx.merchant.findUnique({
      where: { id: merchantId },
      select: { id: true, name: true, require_mfa_all_staff: true, security_version: true },
    });
    if (!shop) throw shopMissing();
    const now = new Date();
    const users = await tx.user.findMany({
      where: { merchant_id: merchantId },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: USER_LIST_LIMIT + 1,
      select: {
        id: true,
        full_name: true,
        role: true,
        status: true,
        mfa_enrollment_required_at: true,
        mfa_factors: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
        _count: {
          select: {
            device_sessions: {
              // SessionGuard's rule: before the absolute expiry and inside the inactivity limit.
              where: {
                status: 'ACTIVE',
                is_revoked: false,
                expires_at: { gt: now },
                last_active_at: { gt: inactivityThreshold(now) },
              },
            },
          },
        },
      },
    });
    return {
      merchant_id: shop.id,
      shop_name: shop.name,
      require_mfa_all_staff: shop.require_mfa_all_staff,
      version: shop.security_version,
      users_truncated: users.length > USER_LIST_LIMIT,
      users: users.slice(0, USER_LIST_LIMIT).map((u) => ({
        user_id: u.id,
        full_name: u.full_name,
        role: u.role,
        status: u.status,
        mfa_active: u.mfa_factors.length > 0,
        mfa_enrollment_required: u.mfa_enrollment_required_at !== null,
        active_sessions: u._count.device_sessions,
      })),
    };
  }

  private audit(
    tx: Tx,
    actor: Operator,
    action: string,
    merchantId: string,
    control: ChangeControl,
    oldValue: Prisma.InputJsonValue,
    newValue: Record<string, unknown>,
    correlationId: string
  ) {
    // merchant_id stays null like FEAT-ADM-04: the platform's record survives the shop.
    return tx.auditLog.create({
      data: {
        merchant_id: null,
        user_id: actor.userId,
        actor: actor.userId,
        action,
        entity_type: 'shop_security',
        entity_id: merchantId,
        old_value: oldValue,
        new_value: {
          ...newValue,
          reason_code: control.reason,
          note: control.note,
          correlation_id: correlationId,
        } as Prisma.InputJsonValue,
        reason: control.reason,
      },
    });
  }

  read(merchantId: string, actor: Operator) {
    return this.run(async (tx) => {
      await assertOperator(tx, actor);
      if (!isUuid(merchantId)) throw shopMissing();
      return this.view(tx, merchantId);
    }, false);
  }

  updateSettings(merchantId: string, actor: Operator, cmd: SettingsCommand, correlationId: string) {
    return this.run(async (tx) => {
      const version = await this.lockShop(tx, merchantId, actor, cmd.expected_version);
      const before = await tx.merchant.findUniqueOrThrow({
        where: { id: merchantId },
        select: { require_mfa_all_staff: true },
      });
      await tx.merchant.update({
        where: { id: merchantId },
        data: { require_mfa_all_staff: cmd.require_mfa_all_staff, security_version: version },
      });
      await this.audit(
        tx,
        actor,
        'shop.security.settings_changed',
        merchantId,
        cmd,
        { require_mfa_all_staff: before.require_mfa_all_staff, version: cmd.expected_version },
        { require_mfa_all_staff: cmd.require_mfa_all_staff, version },
        correlationId
      );
      return { ...(await this.view(tx, merchantId)), outcome: { changed: true } };
    }, true);
  }

  /** D7: force sign-out of every session of the shop, or of one of its users. */
  revokeSessions(merchantId: string, actor: Operator, cmd: RevokeCommand, correlationId: string) {
    return this.run(async (tx) => {
      const version = await this.lockShop(tx, merchantId, actor, cmd.expected_version);
      let targets: string[];
      if (cmd.user_id) {
        const user = await tx.user.findFirst({
          where: { id: cmd.user_id, merchant_id: merchantId },
          select: { id: true },
        });
        if (!user) throw userMissing();
        targets = [user.id];
      } else {
        const rows = await tx.deviceSession.findMany({
          where: { merchant_id: merchantId, status: 'ACTIVE' },
          distinct: ['user_id'],
          select: { user_id: true },
        });
        targets = rows.map((row) => row.user_id);
      }
      let revoked = 0;
      for (const userId of targets) {
        revoked += await this.sessions.revokeTargetUserSessions(
          userId,
          merchantId,
          actor.userId,
          `Platform force sign-out: ${cmd.reason}`,
          correlationId,
          actor.clientIp,
          tx
        );
      }
      await tx.merchant.update({ where: { id: merchantId }, data: { security_version: version } });
      await this.audit(
        tx,
        actor,
        'shop.security.sessions_revoked',
        merchantId,
        cmd,
        { version: cmd.expected_version },
        {
          scope: cmd.user_id ? 'USER' : 'SHOP',
          target_user_id: cmd.user_id,
          revoked_sessions_count: revoked,
          version,
        },
        correlationId
      );
      const view = await this.view(tx, merchantId);
      return { ...view, outcome: { revoked_sessions_count: revoked } };
    }, true);
  }

  /** D7: clear a user's factors, require enrollment at next login and sign the user out. */
  resetMfa(
    merchantId: string,
    userId: string,
    actor: Operator,
    cmd: ChangeControl,
    correlationId: string
  ) {
    return this.run(async (tx) => {
      const version = await this.lockShop(tx, merchantId, actor, cmd.expected_version);
      if (!isUuid(userId)) throw userMissing();
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM users WHERE id = ${userId}::uuid AND merchant_id = ${merchantId}::uuid
        FOR NO KEY UPDATE`;
      if (rows.length === 0) throw userMissing();
      const now = new Date();
      const scope = { user_id: userId, merchant_id: merchantId };
      const factorsReset = await resetMfaFactors(tx, scope, actor.userId, now);
      await tx.user.update({ where: { id: userId }, data: { mfa_enrollment_required_at: now } });
      const revoked = await this.sessions.revokeTargetUserSessions(
        userId,
        merchantId,
        actor.userId,
        `Platform MFA reset: ${cmd.reason}`,
        correlationId,
        actor.clientIp,
        tx
      );
      await tx.merchant.update({ where: { id: merchantId }, data: { security_version: version } });
      await this.audit(
        tx,
        actor,
        'shop.security.mfa_reset',
        merchantId,
        cmd,
        { version: cmd.expected_version },
        {
          target_user_id: userId,
          factors_reset_count: factorsReset,
          revoked_sessions_count: revoked,
          enrollment_required: true,
          version,
        },
        correlationId
      );
      const view = await this.view(tx, merchantId);
      return {
        ...view,
        outcome: { factors_reset_count: factorsReset, revoked_sessions_count: revoked },
      };
    }, true);
  }
}
