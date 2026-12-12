import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { permitsCarrierAction } from '../carrier-accounts/carrier-action-ceiling';
import type { CarrierAddressIds } from '../carrier-address-mapping/carrier-address-gate';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { selectedQuoteValid } from '../quote-snapshots/draft-quote-input';
import { quotedRoute } from '../ghn/ghn-quoted-pickup';
import { orderOrigin } from '../orders/order-scope';
import { versionContent } from '../shipment-drafts/shipment-draft-access';
import type {
  CarrierCreateGateway,
  CarrierCreateRequest,
  CarrierLookupRequest,
} from './carrier-create-gateway';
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
export type CreateRefusal = 'CARRIER_UNSUPPORTED' | 'CARRIER_UNAVAILABLE' | 'ENVIRONMENT_MISMATCH';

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
  if (!row || row.status !== 'ACTIVE' || !permitsCarrierAction(row.permission_profile)) return null;
  if (row.environment !== 'sandbox' && row.environment !== 'production') return null;
  return { ...row, environment: row.environment } as Account;
}

/** The system Owner may use any account; anyone else needs it in their carrier account grants. */
export async function actorGranted(
  tx: Tx,
  actor: { userId: string; merchantId: string },
  account_id: string
): Promise<boolean> {
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { role: true, custom_role_id: true, carrier_account_scopes: true },
  });
  if (!user) return false;
  if (user.role === 'OWNER' && !user.custom_role_id) return true;
  const scopes = user.carrier_account_scopes;
  return scopes.includes('*') || scopes.some((s) => s.toLowerCase() === account_id);
}

/** An account bound to a warehouse ships only from that warehouse (D5). */
export const boundElsewhere = (account: Account, origin_warehouse_id: string | null) =>
  Boolean(account.warehouse_id && account.warehouse_id !== origin_warehouse_id);

/** The account when the actor may book this order with it now; otherwise ACCOUNT_NOT_USABLE. */
export async function accountForActor(
  tx: Tx,
  actor: { userId: string; merchantId: string },
  account_id: string,
  origin_warehouse_id: string | null
): Promise<Account> {
  const account = await activeAccount(tx, actor.merchantId, account_id);
  if (!account || !(await actorGranted(tx, actor, account.id))) return accountNotUsable();
  if (boundElsewhere(account, origin_warehouse_id)) accountNotUsable();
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
): Promise<CreateRefusal | null> {
  if (gateway.configurationIssue?.(account.carrier_code)) return 'CARRIER_UNAVAILABLE';
  if (!gateway.supportsCreate(account.carrier_code)) return 'CARRIER_UNSUPPORTED';
  const environment = gateway.environmentFor?.(account.carrier_code) ?? gateway.environment;
  if (environment !== undefined && environment !== account.environment)
    return 'ENVIRONMENT_MISMATCH';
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

export function refuse(code: CreateRefusal, configurationIssue?: string): never {
  if (code === 'ENVIRONMENT_MISMATCH')
    throw new CanonicalApiException(
      422,
      'CARRIER_UNSUPPORTED',
      'Môi trường của tài khoản khác với môi trường kết nối của hãng vận chuyển',
      false,
      'CHOOSE_ANOTHER_ACCOUNT'
    );
  const unavailable = code === 'CARRIER_UNAVAILABLE';
  throw new CanonicalApiException(
    422,
    code,
    configurationIssue ??
      (unavailable
        ? 'Hãng vận chuyển đang tạm gián đoạn, chưa gửi yêu cầu tạo vận đơn'
        : 'Chưa có xác nhận năng lực tạo vận đơn cho tài khoản này (cần đối tác xác nhận)'),
    unavailable,
    unavailable ? 'RETRY_LATER' : 'CHOOSE_ANOTHER_ACCOUNT'
  );
}

/**
 * The frozen, plain request for one attempt: the booked draft version, the command's reference and
 * the recipient address in the carrier's identifiers (FEAT-ADR-02 D10).
 */
export async function createRequest(
  tx: Tx,
  command: {
    id: string;
    merchant_id: string;
    draft_id: string;
    draft_version: number;
    quote_snapshot_id?: string | null;
  },
  account: Account,
  recipient_address: CarrierAddressIds,
  pickupWarehouse?: string | null,
  pickup?: CarrierCreateRequest['pickup']
): Promise<CarrierCreateRequest> {
  const row = await tx.shipmentDraftVersion.findFirst({
    where: {
      draft_id: command.draft_id,
      merchant_id: command.merchant_id,
      version: command.draft_version,
    },
    include: {
      draft: {
        select: {
          order: {
            select: {
              recipient_name: true,
              recipient_phone: true,
              recipient_address: true,
              recipient_ward: true,
              recipient_province: true,
              items: {
                where: { merchant_id: command.merchant_id },
                select: { name: true, quantity: true },
                orderBy: { line_no: 'asc' },
              },
            },
          },
        },
      },
    },
  });
  // The booked version is written before its command and never changes; a gap is a data fault.
  if (!row) throw new Error('booked draft version missing');
  const warehouse = pickupWarehouse || account.warehouse_id;
  const sender =
    account.carrier_code === 'JT' && warehouse
      ? await tx.warehouse.findFirst({
          where: { merchant_id: command.merchant_id, id: warehouse },
          select: {
            contact_name: true,
            contact_phone: true,
            city: true,
            district: true,
            ward: true,
            address_line: true,
          },
        })
      : null;
  const snapshot =
    command.quote_snapshot_id &&
    (await tx.quoteSnapshot.findFirstOrThrow({
      where: {
        id: command.quote_snapshot_id,
        merchant_id: command.merchant_id,
        carrier_account_id: account.id,
      },
      select: { service_code: true, request_body: true, pickup_address: true, expires_at: true },
    }));
  const recipient = row.draft.order;
  return Object.freeze({
    merchant_id: command.merchant_id,
    carrier_account_id: account.id,
    carrier_code: account.carrier_code,
    environment: account.environment,
    client_reference: clientReference(command.id),
    ...versionContent(row),
    ...(snapshot && {
      service_code: snapshot.service_code,
      selected_quote: {
        expires_at_ms: snapshot.expires_at.getTime(),
        route:
          account.carrier_code === 'GHN'
            ? quotedRoute(snapshot.request_body, snapshot.pickup_address, recipient_address)
            : null,
        ...(account.carrier_code === 'GHTK' && { ghtk_fee_request_body: snapshot.request_body }),
      },
    }),
    ...(account.carrier_code === 'JT' && { sender }),
    ...(pickup !== undefined && { pickup }),
    recipient,
    recipient_address,
  });
}

/**
 * The account for another attempt of a command, or null when the lineage must stop for a person:
 * the account is still active, not bound to another warehouse than the order's, granted to the
 * acting user and still allowed to create (D4, D5).
 */
export async function retryAccount(
  tx: Tx,
  registry: CapabilityRegistry,
  gateway: CarrierCreateGateway,
  actor: { userId: string; merchantId: string },
  command: {
    merchant_id: string;
    draft_id: string;
    carrier_account_id: string;
    draft_version: number;
    quote_snapshot_id: string | null;
  }
): Promise<Account | null> {
  const { merchant_id } = command;
  const draft = await tx.shipmentDraft.findFirstOrThrow({
    where: { id: command.draft_id, merchant_id },
    include: { order: { select: { branch_id: true, warehouse_id: true } } },
  });
  const origin = await orderOrigin(tx, merchant_id, draft.order);
  const account = await activeAccount(tx, merchant_id, command.carrier_account_id);
  if (!account || boundElsewhere(account, origin.warehouse_id)) return null;
  if (!(await actorGranted(tx, actor, account.id))) return null;
  if (
    command.quote_snapshot_id &&
    !(await selectedQuoteValid(
      tx,
      merchant_id,
      draft.order_id,
      command.draft_id,
      { version: command.draft_version, quote_snapshot_id: command.quote_snapshot_id },
      account.id,
      account.carrier_code !== 'GHN' // GHN checks expiry at dispatch, including on a verified retry.
    ))
  )
    return null;
  return (await createRefusal(tx, registry, gateway, merchant_id, account)) ? null : account;
}

/** The frozen lookup by client reference, or null when the carrier has no lookup adapter. */
export function lookupRequest(
  gateway: CarrierCreateGateway,
  command: { id: string; merchant_id: string },
  account: Account
): CarrierLookupRequest | null {
  if (!gateway.supportsLookup(account.carrier_code)) return null;
  return Object.freeze({
    merchant_id: command.merchant_id,
    carrier_account_id: account.id,
    carrier_code: account.carrier_code,
    environment: account.environment,
    client_reference: clientReference(command.id),
  });
}
