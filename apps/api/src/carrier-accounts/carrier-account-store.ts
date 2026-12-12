import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { assertWithinLimit } from '../auth/shop-limits';
import type { CarrierVault } from './carrier-vault';
import type { SealIntent, ConnectIntent } from './carrier-account-input';
import { partnerRef } from '../ghn/ghn-partner';
import type { VerificationQueue } from './verification-queue';
import { auditCorrelationId } from '../audit/audit-correlation';

export interface Caller {
  merchantId: string;
  userId: string;
  correlationId: string;
  support?: { grantId: string };
}
export interface Accepted {
  command_id: string;
  resource_id: string;
  status: 'PENDING';
}

export const keyHash = (key: string) => createHash('sha256').update(key).digest('hex');

/** The command already accepted under this key, if any. */
export function findPrior(tx: Prisma.TransactionClient, merchant_id: string, key_hash: string) {
  return tx.carrierTestRequest.findUnique({
    where: { merchant_id_key_hash: { merchant_id, key_hash } },
    select: { id: true, account_id: true, fingerprint: true },
  });
}

/**
 * Returns the original command for an exact replay; a changed intent under the key conflicts.
 * `legacy` is the same request in A1's fingerprint format, for commands main accepted (D19).
 */
export function replay(
  prior: { id: string; account_id: string; fingerprint: string },
  fingerprint: string,
  legacy?: string
): Accepted {
  if (prior.fingerprint !== fingerprint && (legacy === undefined || prior.fingerprint !== legacy)) {
    throw new CanonicalApiException(
      409,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key đã được dùng cho nội dung kết nối khác',
      false,
      'Tạo Idempotency-Key mới cho yêu cầu đã thay đổi'
    );
  }
  return { command_id: prior.id, resource_id: prior.account_id, status: 'PENDING' };
}

export async function assertAccountSlot(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  carrier: ConnectIntent['carrier_code'],
  alias: string
) {
  // D21: the alias is unique per tenant and carrier, as the database key is.
  const taken = await tx.carrierAccount.findFirst({
    where: { merchant_id, carrier_code: carrier, label: alias },
    select: { id: true },
  });
  if (taken) {
    throw new CanonicalApiException(
      409,
      'CARRIER_ACCOUNT_ALIAS_CONFLICT',
      'Tên gợi nhớ đã được dùng cho tài khoản khác của cửa hàng',
      false,
      'Chọn tên gợi nhớ khác'
    );
  }
  // FEAT-ADM-06 D5: every non-revoked account holds a carrier account slot.
  await assertWithinLimit(tx, merchant_id, 'max_carrier_accounts');
}
/** Writes account, sealed version, verification request and audit on one transaction. */
export async function createAccount(
  tx: Prisma.TransactionClient,
  deps: { vault: CarrierVault; queue: VerificationQueue },
  caller: Caller,
  intent: SealIntent | (ConnectIntent & { partnerShopId: string }),
  receipt: { key_hash: string; fingerprint: string }
): Promise<Accepted> {
  const merchant_id = caller.merchantId;
  await assertAccountSlot(tx, merchant_id, intent.carrier_code, intent.alias);
  const account_id = randomUUID();
  const version_id = randomUUID();
  const ciphertext =
    'partnerShopId' in intent
      ? partnerRef(intent.environment, intent.partnerShopId)
      : deps.vault.seal({ merchant_id, account_id, version_id }, intent.token);
  await tx.carrierAccount.create({
    data: {
      id: account_id,
      merchant_id,
      carrier_code: intent.carrier_code,
      label: intent.alias,
      // Only the vault version id; the credential itself lives in carrier_credential_versions.
      encrypted_credentials: version_id,
      credential_mode: 'partnerShopId' in intent ? 'PLATFORM_PARTNER' : 'SHOP_TOKEN',
      // A requested ACTION profile confers no capability: the tier stays observe-only (AC-06).
      tier: 'L0_OBSERVE',
      status: 'TESTING',
      environment: intent.environment,
      external_account_ref: intent.external_account_ref,
      permission_profile: intent.permission_profile,
      warehouse_id: intent.warehouse_id,
    },
  });
  await tx.carrierCredentialVersion.create({
    data: { id: version_id, merchant_id, account_id, version: 1, ciphertext },
  });
  const job = await deps.queue.enqueue(tx, { merchant_id, account_id, version: 1, ...receipt });
  const staff =
    caller.support &&
    (await tx.user.findUniqueOrThrow({
      where: { id: caller.userId },
      select: { full_name: true },
    }));
  await tx.auditLog.create({
    data: {
      merchant_id,
      user_id: caller.userId,
      actor: caller.userId,
      action: 'carrier.connect.accepted',
      entity_type: 'carrier_account',
      entity_id: account_id,
      new_value: redactSensitiveData({
        correlation_id: auditCorrelationId(caller.correlationId),
        ...(caller.support && {
          on_behalf_shop_id: merchant_id,
          support_grant_id: caller.support.grantId,
          support_staff_name: staff?.full_name ?? null,
        }),
        command_id: job.id,
        carrier_code: intent.carrier_code,
        environment: intent.environment,
        scope: intent.warehouse_id ? 'WAREHOUSE' : 'SHOP',
        permission_profile: intent.permission_profile,
        status: 'TESTING',
      }) as Prisma.InputJsonObject,
    },
  });
  return { command_id: job.id, resource_id: account_id, status: 'PENDING' };
}
