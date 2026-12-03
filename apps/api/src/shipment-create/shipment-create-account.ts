import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { versionContent } from '../shipment-drafts/shipment-draft-access';
import type { CarrierCreateGateway, CarrierCreateRequest } from './carrier-create-gateway';
import { clientReference } from './shipment-create-policy';

type Tx = Prisma.TransactionClient;
export type Account = {
  id: string;
  carrier_code: string;
  environment: string;
  status: string;
  permission_profile: string | null;
  warehouse_id: string | null;
};

export function accountNotUsable(): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tài khoản hãng vận chuyển không dùng được để tạo vận đơn',
    false,
    'CHOOSE_ANOTHER_ACCOUNT',
    [
      {
        field: 'carrier_account_id',
        code: 'ACCOUNT_NOT_USABLE',
        message: 'Chọn tài khoản đang hoạt động, có quyền thao tác, thuộc kho gửi',
      },
    ]
  );
}

/**
 * The shop's account when it can book a shipment now (ST-CARRIER-ACCOUNT): ACTIVE, action
 * permission profile and a known environment. Foreign, missing and unusable accounts look alike.
 */
export async function activeAccount(tx: Tx, merchant_id: string, id: string) {
  const row = await tx.carrierAccount.findFirst({
    where: { merchant_id, id },
    select: {
      id: true,
      carrier_code: true,
      environment: true,
      status: true,
      permission_profile: true,
      warehouse_id: true,
    },
  });
  if (!row || row.status !== 'ACTIVE' || row.permission_profile !== 'ACTION') return null;
  if (row.environment !== 'sandbox' && row.environment !== 'production') return null;
  return { ...row, environment: row.environment } as Account;
}

/**
 * The actor may use the account: the system Owner always; anyone else needs it in their carrier
 * account grants. An account bound to a warehouse ships only from that warehouse (D5).
 */
export async function accountForActor(
  tx: Tx,
  actor: { userId: string; merchantId: string },
  account_id: string,
  origin_warehouse_id: string | null
): Promise<Account> {
  const account = await activeAccount(tx, actor.merchantId, account_id);
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { role: true, custom_role_id: true, carrier_account_scopes: true },
  });
  if (!account || !user) return accountNotUsable();
  const owner = user.role === 'OWNER' && !user.custom_role_id;
  const granted =
    owner ||
    user.carrier_account_scopes.includes('*') ||
    user.carrier_account_scopes.some((s) => s.toLowerCase() === account.id);
  if (!granted) return accountNotUsable();
  if (account.warehouse_id && account.warehouse_id !== origin_warehouse_id) accountNotUsable();
  return account;
}

/**
 * Capability gate before any carrier call (CARRIER-ADAPTER: capability checks precede commands):
 * a wired adapter and recorded or default evidence that the account may create. Returns the
 * refusal code, or null when the create may be sent.
 */
export async function createRefusal(
  tx: Tx,
  registry: CapabilityRegistry,
  gateway: CarrierCreateGateway,
  merchant_id: string,
  account: Account
): Promise<'CARRIER_UNSUPPORTED' | 'CARRIER_UNAVAILABLE' | null> {
  if (!gateway.supportsCreate(account.carrier_code)) return 'CARRIER_UNSUPPORTED';
  const decision = await registry.check(tx, {
    merchant_id,
    account_id: account.id,
    capability: 'CREATE',
  });
  if (decision.allowed) return null;
  return decision.outcome === 'TEMPORARILY_UNAVAILABLE'
    ? 'CARRIER_UNAVAILABLE'
    : 'CARRIER_UNSUPPORTED';
}

export function refuse(code: 'CARRIER_UNSUPPORTED' | 'CARRIER_UNAVAILABLE'): never {
  const unavailable = code === 'CARRIER_UNAVAILABLE';
  throw new CanonicalApiException(
    422,
    code,
    unavailable
      ? 'Hãng vận chuyển đang tạm gián đoạn, chưa gửi yêu cầu tạo vận đơn'
      : 'Chưa có xác nhận năng lực tạo vận đơn cho tài khoản này (cần đối tác xác nhận)',
    unavailable,
    unavailable ? 'RETRY_LATER' : 'CHOOSE_ANOTHER_ACCOUNT'
  );
}

/** The frozen, plain request for one attempt: the booked draft version and the command's reference. */
export async function createRequest(
  tx: Tx,
  command: { id: string; merchant_id: string; draft_id: string; draft_version: number },
  account: Account
): Promise<CarrierCreateRequest> {
  const row = await tx.shipmentDraftVersion.findFirst({
    where: {
      draft_id: command.draft_id,
      merchant_id: command.merchant_id,
      version: command.draft_version,
    },
  });
  // The booked version is written before its command and never changes; a gap is a data fault.
  if (!row) throw new Error('booked draft version missing');
  return Object.freeze({
    merchant_id: command.merchant_id,
    carrier_account_id: account.id,
    carrier_code: account.carrier_code,
    environment: account.environment,
    client_reference: clientReference(command.id),
    ...versionContent(row),
  });
}
