import { randomUUID } from 'node:crypto';
import type { GhnPendingLink, Prisma } from '@prisma/client';
import { probeOnce, type CarrierProbe } from './carrier-probe';
import type { ActorContext } from '../rbac/rbac.dto';
import { forbidden } from './carrier-account-scope';
import { assertAccountSlot } from './carrier-account-store';
import { linkError, type startInput } from './ghn-link-input';
import type { CarrierVault } from './carrier-vault';
type Tx = Prisma.TransactionClient;
export type Scope = { merchant_id: string; user_id: string };
export const scoped = (actor: ActorContext): Scope =>
  actor.merchantId && actor.userId && actor.sessionId
    ? { merchant_id: actor.merchantId, user_id: actor.userId }
    : forbidden();
export const address = (s: Scope, id: string) => ({
  merchant_id: s.merchant_id,
  account_id: s.user_id,
  version_id: id,
});

export function audit(
  tx: Tx,
  s: Scope,
  id: string,
  event: 'created' | 'verified' | 'failed',
  state: string
) {
  return tx.auditLog.create({
    data: {
      ...s,
      actor: s.user_id,
      action: `carrier.link.${event}`,
      entity_type: 'ghn_link',
      entity_id: id,
      new_value: { state },
    },
  });
}

export async function reserveChallenge(
  tx: Tx,
  s: Scope,
  vault: CarrierVault,
  partnerShopId: string,
  { phone, ...intent }: ReturnType<typeof startInput>
) {
  const linkedElsewhere = await tx.carrierAccount.findFirst({
    where: {
      merchant_id: { not: s.merchant_id },
      carrier_code: 'GHN',
      credential_mode: 'PLATFORM_PARTNER',
      status: 'ACTIVE',
      environment: intent.environment,
      external_account_ref: intent.shop_id,
    },
    select: { status: true },
  });
  if (linkedElsewhere)
    return linkError(
      409,
      'CARRIER_STORE_ALREADY_LINKED',
      'Cửa hàng GHN này đã được liên kết với một nhà bán hàng khác.'
    );
  const unresolved = await tx.ghnPendingLink.findFirst({
    where: {
      merchant_id: s.merchant_id,
      shop_id: intent.shop_id,
      environment: intent.environment,
      state: { in: ['SUBMITTING', 'RECONCILE', 'GRANTED'] },
    },
    select: { id: true },
  });
  if (unresolved)
    return linkError(409, 'LINK_RECONCILING', 'Yêu cầu kết nối đang chờ đối chiếu với GHN.');
  await assertAccountSlot(tx, s.merchant_id, 'GHN', intent.alias);
  const phone_digest = vault.fingerprint(
    'ghn-otp-sms',
    JSON.stringify([intent.environment, phone])
  );
  // A shared throttle contains only the keyed digest. A lost SMS acknowledgement still consumes the slot.
  const reserved =
    await tx.$executeRaw`INSERT INTO ghn_sms_cooldowns (digest,sent_at) VALUES (${phone_digest},now())
        ON CONFLICT(digest) DO UPDATE SET sent_at=now() WHERE ghn_sms_cooldowns.sent_at <= now() - interval '60 seconds'`;
  if (!reserved)
    return linkError(429, 'OTP_RESEND_COOLDOWN', 'Vui lòng chờ 60 giây trước khi gửi lại mã.');
  await tx.ghnPendingLink.updateMany({
    where: {
      merchant_id: s.merchant_id,
      environment: intent.environment,
      OR: [{ phone_digest }, { shop_id: intent.shop_id }],
      state: { in: ['PENDING', 'SENDING'] },
    },
    data: { state: 'EXPIRED' },
  });
  const link = await tx.ghnPendingLink.create({
    data: {
      ...s,
      ...intent,
      id: randomUUID(),
      partner_shop_id: partnerShopId,
      phone_digest,
      masked_phone: '•••• ' + phone.slice(-4),
    },
  });
  await audit(tx, s, link.id, 'created', 'SENDING');

  return link;
}

// A partner-wide shop list cannot identify the tenant. Recover only an independently
// verified shop-owned binding, still current and inside the exact warehouse scope.
export async function verifiedShopBinding(tx: Tx, link: GhnPendingLink) {
  const rows = await tx.$queryRaw<
    { account_id: string; version_id: string; ciphertext: string }[]
  >`SELECT a.id AS account_id,v.id AS version_id,v.ciphertext FROM carrier_accounts a
 JOIN carrier_credential_versions v ON v.merchant_id=a.merchant_id AND v.account_id=a.id AND v.id::text=a.encrypted_credentials
 JOIN carrier_test_requests r ON r.merchant_id=a.merchant_id AND r.account_id=a.id AND r.version=v.version
 WHERE a.merchant_id=${link.merchant_id}::uuid AND a.carrier_code='GHN' AND a.status='ACTIVE' AND a.credential_mode='SHOP_TOKEN'
 AND a.environment=${link.environment} AND a.external_account_ref=${link.shop_id}
 AND a.warehouse_id IS NOT DISTINCT FROM ${link.warehouse_id}::uuid
 AND v.status='CURRENT' AND (v.expires_at IS NULL OR v.expires_at>now())
 AND r.status='SUCCEEDED' AND 'SHOP_ACCESS'=ANY(r.capabilities) AND r.checked_at<=${link.sent_at} ORDER BY a.id LIMIT 1`;
  return rows[0];
}

export async function confirmShopAccess(
  db: Tx,
  link: GhnPendingLink,
  partnerToken: string,
  probe: CarrierProbe,
  vault: CarrierVault
) {
  const input = { environment: link.environment, carrierCode: 'GHN', shopId: link.shop_id };
  const check = async (open: () => string) =>
    (await probeOnce(probe, open, input, link.shop_id, 7000)).result.capabilities.includes(
      'SHOP_ACCESS'
    );
  const visible = await check(() => partnerToken);
  const binding = visible ? await verifiedShopBinding(db, link) : undefined;
  if (!binding) return { visible };
  const confirmed = await check(() =>
    vault.open(
      {
        merchant_id: link.merchant_id,
        account_id: binding.account_id,
        version_id: binding.version_id,
      },
      binding.ciphertext
    )
  );
  return { visible, versionId: confirmed ? binding.version_id : undefined };
}
