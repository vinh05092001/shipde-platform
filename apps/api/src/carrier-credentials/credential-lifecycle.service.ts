import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { formatStructuredLog, redactSensitiveData } from '@shipde/config';
import type { components } from '@shipde/contracts';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { authorizeCredentialChange } from './credential-authority';
import { keyHash } from '../carrier-accounts/carrier-account-store';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  assertCarrierSupport,
  type CarrierSupport,
} from '../carrier-accounts/carrier-support-access';
import { supportAccessRequired } from '../support-access/support-grant.guard';
import { accountId, assertFutureExpiry, rotateInput } from './credential-input';

type Result = components['schemas']['CarrierCredentialLifecycleResult'];
type Tx = Prisma.TransactionClient;
interface Caller {
  merchant_id: string;
  user_id: string;
  correlation: string;
  support?: CarrierSupport;
}
interface Locked {
  id: string;
  status: string;
  version: number | null;
}

/** D1: the only states a credential can be rotated from; REVOKED, DRAFT and others conflict. */
const ROTATABLE = new Set(['TESTING', 'ACTIVE', 'DEGRADED', 'EXPIRED', 'INVALID']);

const masked = (value: Record<string, unknown>) =>
  redactSensitiveData(value) as Prisma.InputJsonObject;

function conflict(code: string, message: string, next: string): never {
  throw new CanonicalApiException(409, code, message, false, next);
}

/** FEAT-CAR-05 A1: owner-only rotation and revocation of one connected account's credential. */
@Injectable()
export class CredentialLifecycleService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CarrierVault) private readonly vault: CarrierVault
  ) {}

  rotate(
    actor: ActorContext,
    id: unknown,
    body: unknown,
    key: unknown,
    correlation: string,
    support?: CarrierSupport
  ) {
    const input = rotateInput(id, body, key);
    return this.run(
      actor,
      input.account,
      correlation,
      async (tx, caller, account) => {
        const key_hash = keyHash(input.key);
        // HMAC under the vault key: the receipt binds the token without retaining it (D5).
        // Computed only when needed, so a state conflict never depends on the vault (D1). A declared
        // expiry is bound too (D11); without one the A1 receipt shape is unchanged.
        const expires = input.expires_at?.toISOString();
        const fingerprint = () =>
          this.vault.fingerprint(
            caller.merchant_id,
            JSON.stringify(['rotate', account.id, input.token, ...(expires ? [expires] : [])])
          );
        const prior = await tx.carrierCredentialVersion.findUnique({
          where: { merchant_id_key_hash: { merchant_id: caller.merchant_id, key_hash } },
          select: { account_id: true, version: true, fingerprint: true },
        });
        // Replay comes before eligibility: an accepted rotation replays even after a later revoke.
        if (prior) {
          if (prior.fingerprint !== fingerprint())
            conflict(
              'IDEMPOTENCY_CONFLICT',
              'Idempotency-Key đã được dùng cho yêu cầu khác',
              'Tạo Idempotency-Key mới cho yêu cầu đã thay đổi'
            );
          return { id: prior.account_id, status: 'TESTING', credential_version: prior.version };
        }
        // After the replay lookup, so replaying an accepted rotation after its date still replays.
        assertFutureExpiry(input.expires_at, new Date());
        if (account.status === 'REVOKED') {
          conflict(
            'CARRIER_ACCOUNT_STATE_CONFLICT',
            'Tài khoản đã bị thu hồi thông tin xác thực',
            'Kết nối một tài khoản mới'
          );
        }
        if (!ROTATABLE.has(account.status)) {
          conflict(
            'CARRIER_ACCOUNT_STATE_CONFLICT',
            'Trạng thái tài khoản không cho phép đổi thông tin xác thực',
            'Hoàn tất kết nối tài khoản trước khi đổi thông tin xác thực'
          );
        }
        const version = (account.version ?? 0) + 1;
        const version_id = randomUUID();
        const address = { merchant_id: caller.merchant_id, account_id: account.id, version_id };
        const ciphertext = this.vault.seal(address, input.token);
        const retired = await this.retire(tx, caller.merchant_id, account.id, 'SUPERSEDED');
        await tx.carrierCredentialVersion.create({
          // Explicit columns: the vault address names the row id `version_id`, which is no column.
          data: {
            id: version_id,
            merchant_id: caller.merchant_id,
            account_id: account.id,
            version,
            ciphertext,
            key_hash,
            fingerprint: fingerprint(),
            expires_at: input.expires_at,
          },
          select: { id: true },
        });
        await this.setAccount(tx, caller.merchant_id, account.id, {
          encrypted_credentials: version_id,
          credential_mode: 'SHOP_TOKEN',
          status: 'TESTING',
        });
        // `version`, not `credential_version`: the audit redactor masks keys containing "credential".
        await this.audit(tx, caller, account.id, 'carrier.credential.rotated', {
          old_value: { status: account.status, version: account.version },
          new_value: {
            status: 'TESTING',
            version,
            superseded_versions: retired,
            expires_at: expires ?? null,
          },
        });
        return { id: account.id, status: 'TESTING', credential_version: version };
      },
      support
    );
  }

  revoke(actor: ActorContext, id: unknown, correlation: string) {
    return this.run(actor, accountId(id), correlation, async (tx, caller, account) => {
      // Revoking an already revoked account is a no-op that reports the same state (D6).
      if (account.status !== 'REVOKED') {
        const retired = await this.retire(tx, caller.merchant_id, account.id, 'REVOKED');
        // The pointer is retired with the versions: no erased version stays referenced (D3).
        await this.setAccount(tx, caller.merchant_id, account.id, {
          status: 'REVOKED',
          encrypted_credentials: '',
        });
        await this.audit(tx, caller, account.id, 'carrier.credential.revoked', {
          old_value: { status: account.status, version: account.version },
          new_value: { status: 'REVOKED', revoked_versions: retired },
        });
      }
      // No version stays usable after revocation, so there is no current version to report.
      return { id: account.id, status: 'REVOKED', credential_version: null };
    });
  }

  /** Authorizes, locks the tenant-qualified account and commits the step with its audit. */
  private async run(
    actor: ActorContext,
    id: string,
    correlation: string,
    step: (tx: Tx, caller: Caller, account: Locked) => Promise<Result>,
    support?: CarrierSupport
  ): Promise<Result> {
    const { merchantId: merchant_id, userId: user_id } = actor;
    if (!merchant_id || !user_id || !actor.sessionId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của chủ cửa hàng');
    }
    const caller = { merchant_id, user_id, correlation, support };
    let result: Result | null;
    try {
      result = await this.db.$transaction(
        async (tx) => {
          await authorizeCredentialChange(tx, this.rbac, actor, support);
          const account = await this.lock(tx, merchant_id, id);
          if (support) await authorizeCredentialChange(tx, this.rbac, actor, support);
          if (!account) {
            // The probe is audited in the caller's tenant without the requested ID (D4).
            await this.audit(tx, caller, 'carrier_account', 'carrier.credential.denied', {});
            return null;
          }
          const outcome = await step(tx, caller, account);
          // The row locks serialize changes to consent and the session, but time keeps moving.
          if (support) await authorizeCredentialChange(tx, this.rbac, actor, support);
          return outcome;
        },
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      // Class name only: driver messages can echo query arguments. Production runs Nest with
      // `logger: false`, so the structured line is written directly.
      console.warn(
        formatStructuredLog({
          level: 'warn',
          service: 'api',
          message: 'Carrier account lifecycle command failed',
          correlationId: correlation,
          metadata: { error: err instanceof Error ? err.constructor.name : typeof err },
        })
      );
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa xác nhận được kết quả',
        true,
        'Thử lại với cùng Idempotency-Key hoặc tải lại danh sách tài khoản'
      );
    }
    if (!result) {
      if (support) throw supportAccessRequired();
      throw new CanonicalApiException(404, 'CARRIER_ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản');
    }
    return result;
  }

  /** Legacy rows without an environment are not connected accounts and answer like foreign IDs. */
  private async lock(tx: Tx, merchant_id: string, id: string): Promise<Locked | undefined> {
    const [account] = await tx.$queryRaw<Locked[]>`
      SELECT a.id, a.status, v.version
      FROM carrier_accounts a
      LEFT JOIN carrier_credential_versions v
        ON v.merchant_id = a.merchant_id AND v.account_id = a.id AND v.status = 'CURRENT'
      WHERE a.merchant_id = ${merchant_id}::uuid AND a.id = ${id}::uuid
        AND a.environment IS NOT NULL
      FOR UPDATE OF a`;
    return account;
  }

  /** D3: a retired version is erased; only its number, state and time remain. */
  private async retire(tx: Tx, merchant_id: string, account_id: string, status: string) {
    const { count } = await tx.carrierCredentialVersion.updateMany({
      where: {
        merchant_id,
        account_id,
        status: status === 'REVOKED' ? { not: status } : 'CURRENT',
      },
      data: { status, ciphertext: '', retired_at: new Date() },
    });
    return count;
  }

  private async setAccount(
    tx: Tx,
    merchant_id: string,
    id: string,
    data: Prisma.CarrierAccountUpdateInput
  ) {
    await tx.carrierAccount.update({
      where: { merchant_id_id: { merchant_id, id } },
      data,
      select: { id: true },
    });
  }

  private async audit(
    tx: Tx,
    caller: Caller,
    entity: string,
    action: string,
    values: { old_value?: Record<string, unknown>; new_value?: Record<string, unknown> }
  ) {
    const denied = action.endsWith('.denied');
    await tx.auditLog.create({
      data: {
        merchant_id: caller.merchant_id,
        user_id: caller.user_id,
        actor: caller.user_id,
        action,
        entity_type: denied ? 'security' : 'carrier_account',
        entity_id: entity,
        reason: auditCorrelationReason(caller.correlation),
        ...(values.old_value && { old_value: masked(values.old_value) }),
        ...(values.new_value && {
          new_value: masked({
            ...values.new_value,
            ...(caller.support && {
              support_grant_id: caller.support.grantId,
              on_behalf_shop_id: caller.merchant_id,
            }),
          }),
        }),
      },
    });
  }
}
