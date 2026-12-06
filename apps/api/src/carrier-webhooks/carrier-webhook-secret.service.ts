import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { components } from '@shipde/contracts';
import { auditCorrelationId, auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { assertLiveSession, CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import { keyHash } from '../carrier-accounts/carrier-account-store';
import { logFailure } from '../carrier-accounts/carrier-accounts-exception.filter';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isMfaAssuranceFresh, RbacService } from '../rbac/rbac.service';
import type { WebhookSecretBodyError } from './webhook-secret-body-parser';
import { parseRevealInput, parseRotateInput } from './webhook-secret-input';

type Tx = Prisma.TransactionClient;
export type WebhookSecretView = components['schemas']['CarrierWebhookSecret'];

interface Caller {
  merchant_id: string;
  user_id: string;
  correlation: string;
}

interface LockedAccount {
  id: string;
  status: string;
  webhook_secret_version: number;
  webhook_secret_previous_version: number | null;
  webhook_secret_previous_expires_at: Date | null;
  webhook_secret_rotated_at: Date | null;
}

/** Revoked and unconnected draft accounts never expose or rotate webhook secrets. */
const BLOCKED_STATUSES = new Set(['REVOKED', 'DRAFT']);

const isUniqueKeyRace = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

const masked = (value: Record<string, unknown>) =>
  redactSensitiveData(value) as Prisma.InputJsonObject;

function vaultUnavailable(): never {
  throw new CanonicalApiException(
    503,
    'SERVICE_UNAVAILABLE',
    'Dịch vụ bí mật webhook tạm thời không khả dụng',
    true
  );
}

function stateConflict(message: string, nextAction?: string): never {
  throw new CanonicalApiException(
    409,
    'CARRIER_ACCOUNT_STATE_CONFLICT',
    message,
    false,
    nextAction
  );
}

function idempotencyConflict(): never {
  throw new CanonicalApiException(
    409,
    'IDEMPOTENCY_CONFLICT',
    'Idempotency-Key đã được dùng cho yêu cầu xoay bí mật khác',
    false,
    'Tạo Idempotency-Key mới cho yêu cầu đã thay đổi'
  );
}

/**
 * FEAT-TRK-01 Slice A2b (AC-TRK-01-07): merchant-scoped owner reveal and rotation of derived
 * per-account webhook signing secrets. Never persists plaintext secrets; stores only version,
 * bounded overlap metadata, and idempotency receipts atomically with audit rows.
 */
@Injectable()
export class CarrierWebhookSecretService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CarrierVault) private readonly vault: CarrierVault
  ) {}

  async reveal(
    actor: ActorContext,
    id: unknown,
    correlation: string,
    bodyError?: WebhookSecretBodyError
  ): Promise<WebhookSecretView> {
    const caller = this.requireCaller(actor, correlation);
    return this.execute(caller, 'carrier.webhook_secret.reveal.denied', async () => {
      const result = await this.db.$transaction(
        async (tx) => {
          await this.authorizeOwner(tx, actor);
          const accountId = parseRevealInput(id, bodyError);
          const account = await this.lockAccount(tx, caller.merchant_id, accountId, false);
          if (!account) {
            await this.auditDeniedInTx(tx, caller, 'carrier.webhook_secret.reveal.denied');
            return null;
          }
          if (BLOCKED_STATUSES.has(account.status.toUpperCase())) {
            stateConflict(
              'Trạng thái tài khoản không cho phép xem bí mật webhook',
              'Sử dụng tài khoản hãng đang hoạt động'
            );
          }
          if (!this.vault.ready) vaultUnavailable();

          const now = new Date();
          const overlapActive =
            account.webhook_secret_previous_version !== null &&
            account.webhook_secret_previous_expires_at !== null &&
            now.getTime() < account.webhook_secret_previous_expires_at.getTime();
          const previousVersion = overlapActive ? account.webhook_secret_previous_version : null;
          const previousExpiresAt =
            overlapActive && account.webhook_secret_previous_expires_at
              ? account.webhook_secret_previous_expires_at.toISOString()
              : null;

          // Non-sensitive metadata only: key names avoid `secret`/`key` so redactSensitiveData preserves them.
          await tx.auditLog.create({
            data: {
              merchant_id: caller.merchant_id,
              user_id: caller.user_id,
              actor: caller.user_id,
              action: 'carrier.webhook_secret.revealed',
              entity_type: 'carrier_account',
              entity_id: account.id,
              reason: auditCorrelationReason(caller.correlation),
              new_value: masked({
                correlation_id: auditCorrelationId(caller.correlation),
                version: account.webhook_secret_version,
                overlap_active: overlapActive,
              }),
            },
          });

          const secret = this.vault
            .webhookSecret(account.id, account.webhook_secret_version)
            .toString('hex');
          return {
            account_id: account.id,
            key_version: account.webhook_secret_version,
            signature_prefix: `v${account.webhook_secret_version}`,
            secret,
            secret_encoding: 'hex' as const,
            previous_key_version: previousVersion,
            previous_expires_at: previousExpiresAt,
            rotated_at: account.webhook_secret_rotated_at?.toISOString() ?? null,
          };
        },
        { isolationLevel: 'ReadCommitted' }
      );

      if (!result) {
        throw new CanonicalApiException(
          404,
          'CARRIER_ACCOUNT_NOT_FOUND',
          'Không tìm thấy tài khoản hãng'
        );
      }
      return result;
    });
  }

  async rotate(
    actor: ActorContext,
    id: unknown,
    body: unknown,
    idempotencyKey: unknown,
    correlation: string,
    bodyError?: WebhookSecretBodyError
  ): Promise<WebhookSecretView> {
    const caller = this.requireCaller(actor, correlation);
    return this.execute(caller, 'carrier.webhook_secret.rotate.denied', async () => {
      try {
        return await this.rotateOnce(actor, caller, id, body, idempotencyKey, bodyError);
      } catch (err) {
        // Cross-account Idempotency-Key race: one retry observes the committed receipt and answers 409.
        if (!isUniqueKeyRace(err)) throw err;
        return await this.rotateOnce(actor, caller, id, body, idempotencyKey, bodyError);
      }
    });
  }

  private async rotateOnce(
    actor: ActorContext,
    caller: Caller,
    id: unknown,
    body: unknown,
    idempotencyKey: unknown,
    bodyError?: WebhookSecretBodyError
  ): Promise<WebhookSecretView> {
    const result = await this.db.$transaction(
      async (tx) => {
        await this.authorizeOwner(tx, actor);
        const input = parseRotateInput(id, body, idempotencyKey, bodyError);
        const account = await this.lockAccount(tx, caller.merchant_id, input.accountId, true);
        if (!account) {
          await this.auditDeniedInTx(tx, caller, 'carrier.webhook_secret.rotate.denied');
          return null;
        }
        if (BLOCKED_STATUSES.has(account.status.toUpperCase())) {
          stateConflict(
            'Trạng thái tài khoản không cho phép xoay bí mật webhook',
            'Sử dụng tài khoản hãng đang hoạt động'
          );
        }
        if (!this.vault.ready) vaultUnavailable();

        const key_hash = keyHash(input.key);
        const fingerprint = this.vault.fingerprint(
          caller.merchant_id,
          JSON.stringify(['webhook_secret_rotate', account.id, input.overlap_seconds])
        );

        const prior = await tx.carrierWebhookSecretRotation.findUnique({
          where: { merchant_id_key_hash: { merchant_id: caller.merchant_id, key_hash } },
          select: {
            carrier_account_id: true,
            fingerprint: true,
            version: true,
            previous_version: true,
            previous_expires_at: true,
            rotated_at: true,
          },
        });

        if (prior) {
          if (prior.carrier_account_id !== account.id || prior.fingerprint !== fingerprint) {
            idempotencyConflict();
          }
          // Never re-expose a superseded version after a newer rotation has committed.
          if (prior.version !== account.webhook_secret_version) {
            stateConflict(
              'Phiên bản bí mật của yêu cầu này đã bị thay thế bởi lần xoay mới hơn',
              'Gọi thao tác xem bí mật để lấy phiên bản hiện tại'
            );
          }
          await tx.auditLog.create({
            data: {
              merchant_id: caller.merchant_id,
              user_id: caller.user_id,
              actor: caller.user_id,
              action: 'carrier.webhook_secret.revealed',
              entity_type: 'carrier_account',
              entity_id: account.id,
              reason: auditCorrelationReason(caller.correlation),
              new_value: masked({
                correlation_id: auditCorrelationId(caller.correlation),
                version: prior.version,
                replay: true,
              }),
            },
          });
          const secret = this.vault.webhookSecret(account.id, prior.version).toString('hex');
          return {
            account_id: account.id,
            key_version: prior.version,
            signature_prefix: `v${prior.version}`,
            secret,
            secret_encoding: 'hex' as const,
            previous_key_version: prior.previous_version,
            previous_expires_at: prior.previous_expires_at?.toISOString() ?? null,
            rotated_at: prior.rotated_at.toISOString(),
          };
        }

        const now = new Date();
        const priorVersion = account.webhook_secret_version;
        const priorPreviousVersion = account.webhook_secret_previous_version;
        const priorPreviousExpiresAt =
          account.webhook_secret_previous_expires_at?.toISOString() ?? null;
        const nextVersion = priorVersion + 1;
        const previousVersion = input.overlap_seconds > 0 ? priorVersion : null;
        const previousExpiresAt =
          input.overlap_seconds > 0 ? new Date(now.getTime() + input.overlap_seconds * 1000) : null;

        await tx.carrierAccount.update({
          where: { merchant_id_id: { merchant_id: caller.merchant_id, id: account.id } },
          data: {
            webhook_secret_version: nextVersion,
            webhook_secret_previous_version: previousVersion,
            webhook_secret_previous_expires_at: previousExpiresAt,
            webhook_secret_rotated_at: now,
          },
          select: { id: true },
        });

        await tx.carrierWebhookSecretRotation.create({
          data: {
            merchant_id: caller.merchant_id,
            carrier_account_id: account.id,
            key_hash,
            fingerprint,
            version: nextVersion,
            previous_version: previousVersion,
            previous_expires_at: previousExpiresAt,
            rotated_at: now,
          },
          select: { id: true },
        });

        await tx.auditLog.create({
          data: {
            merchant_id: caller.merchant_id,
            user_id: caller.user_id,
            actor: caller.user_id,
            action: 'carrier.webhook_secret.rotated',
            entity_type: 'carrier_account',
            entity_id: account.id,
            reason: auditCorrelationReason(caller.correlation),
            old_value: masked({
              version: priorVersion,
              previous_version: priorPreviousVersion,
              previous_expires_at: priorPreviousExpiresAt,
            }),
            new_value: masked({
              correlation_id: auditCorrelationId(caller.correlation),
              version: nextVersion,
              previous_version: previousVersion,
              previous_expires_at: previousExpiresAt?.toISOString() ?? null,
              overlap_seconds: input.overlap_seconds,
            }),
          },
        });

        const secret = this.vault.webhookSecret(account.id, nextVersion).toString('hex');
        return {
          account_id: account.id,
          key_version: nextVersion,
          signature_prefix: `v${nextVersion}`,
          secret,
          secret_encoding: 'hex' as const,
          previous_key_version: previousVersion,
          previous_expires_at: previousExpiresAt?.toISOString() ?? null,
          rotated_at: now.toISOString(),
        };
      },
      { isolationLevel: 'ReadCommitted' }
    );

    if (!result) {
      throw new CanonicalApiException(
        404,
        'CARRIER_ACCOUNT_NOT_FOUND',
        'Không tìm thấy tài khoản hãng'
      );
    }
    return result;
  }

  private requireCaller(actor: ActorContext, correlation: string): Caller {
    if (!actor.merchantId || !actor.userId || !actor.sessionId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của chủ cửa hàng');
    }
    return { merchant_id: actor.merchantId, user_id: actor.userId, correlation };
  }

  private async execute<T>(
    caller: Caller,
    deniedAction: string,
    work: () => Promise<T>
  ): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof CanonicalApiException) {
        if (err.getStatus() === 403) {
          await this.auditDeniedOutsideTx(caller, deniedAction, err.code);
        }
        throw err;
      }
      // Log only error class name and sanitized correlation ID; never echo secrets or SQL args.
      logFailure('carrier webhook secret operation failed', caller.correlation, err);
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa thể xử lý yêu cầu bí mật webhook lúc này',
        true,
        'Thử lại với cùng Idempotency-Key hoặc kiểm tra lại trạng thái tài khoản'
      );
    }
  }

  /** Live built-in owner capability + active session (incl. inactivity) + fresh server-verified MFA. */
  private async authorizeOwner(tx: Tx, actor: ActorContext) {
    const { actorSnapshot } = await this.rbac.lockAndAuthorizeActor(tx, actor, [
      CONNECT_PERMISSION,
    ]);
    await assertLiveSession(tx, actorSnapshot);
    if (actorSnapshot.role !== 'OWNER' || actorSnapshot.customRoleId) {
      throw new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Chỉ chủ cửa hàng mới được xem hoặc xoay bí mật webhook'
      );
    }
    if (!isMfaAssuranceFresh(actorSnapshot.authAssurance, actorSnapshot.mfaVerifiedAt)) {
      throw new CanonicalApiException(
        403,
        'MFA_FRESH_AUTH_REQUIRED',
        'Vui lòng xác thực lại hai yếu tố'
      );
    }
  }

  private async lockAccount(
    tx: Tx,
    merchant_id: string,
    id: string,
    exclusive: boolean
  ): Promise<LockedAccount | undefined> {
    const rows = exclusive
      ? await tx.$queryRaw<LockedAccount[]>`
          SELECT id, status, webhook_secret_version, webhook_secret_previous_version,
                 webhook_secret_previous_expires_at, webhook_secret_rotated_at
          FROM carrier_accounts
          WHERE merchant_id = ${merchant_id}::uuid AND id = ${id}::uuid
          FOR UPDATE`
      : await tx.$queryRaw<LockedAccount[]>`
          SELECT id, status, webhook_secret_version, webhook_secret_previous_version,
                 webhook_secret_previous_expires_at, webhook_secret_rotated_at
          FROM carrier_accounts
          WHERE merchant_id = ${merchant_id}::uuid AND id = ${id}::uuid
          FOR SHARE`;
    return rows[0];
  }

  /** Audits cross-tenant or missing-account probes inside the caller's tenant without foreign IDs. */
  private async auditDeniedInTx(tx: Tx, caller: Caller, action: string) {
    await tx.auditLog.create({
      data: {
        merchant_id: caller.merchant_id,
        user_id: caller.user_id,
        actor: caller.user_id,
        action,
        entity_type: 'security',
        entity_id: 'carrier_account',
        reason: auditCorrelationReason(caller.correlation),
        new_value: masked({
          correlation_id: auditCorrelationId(caller.correlation),
          outcome: 'CARRIER_ACCOUNT_NOT_FOUND',
        }),
      },
    });
  }

  /** Audits 403 owner/MFA denials outside the rolled-back transaction without secrets or account IDs. */
  private async auditDeniedOutsideTx(caller: Caller, action: string, outcome: string) {
    try {
      await this.db.auditLog.create({
        data: {
          merchant_id: caller.merchant_id,
          user_id: caller.user_id,
          actor: caller.user_id,
          action,
          entity_type: 'security',
          entity_id: 'carrier_account',
          reason: auditCorrelationReason(caller.correlation),
          new_value: masked({
            correlation_id: auditCorrelationId(caller.correlation),
            outcome,
          }),
        },
      });
    } catch (err) {
      logFailure('carrier webhook secret denial audit failed', caller.correlation, err);
    }
  }
}
