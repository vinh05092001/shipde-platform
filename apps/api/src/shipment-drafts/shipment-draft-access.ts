import type { Order, Prisma, ShipmentDraft, ShipmentDraftVersion } from '@prisma/client';
import {
  CanonicalPermissionCode,
  type ShipmentDraft as ShipmentDraftView,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { FEE_PAYERS } from '../orders/order-input';
import { orderInScope, orderOrigin, orderScopes, type OrderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import type { BaseContent, DraftContent } from './shipment-draft-input';

/** RBAC matrix "Create/update shipment" (D7). Read, create and edit of a draft all need it. */
export const SHIPMENT_DRAFT_PERMISSION = CanonicalPermissionCode.SHIPMENT_CREATE_UPDATE;

type Tx = Prisma.TransactionClient;
type OrderRow = Pick<Order, 'branch_id' | 'warehouse_id'>;
export type Access = 'none' | 'read' | 'write';

export function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bản nháp vận đơn');
}

export function scopeForbidden(): never {
  throw new CanonicalApiException(
    403,
    'SCOPE_FORBIDDEN',
    'Bạn không được sửa vận đơn của kho hoặc chi nhánh này'
  );
}

/**
 * Locks the actor and reads its permissions and scopes in the caller's snapshot, so a revocation
 * after the guard ran is honoured by the same transaction that reads the order and draft.
 */
export async function authorize(rbac: RbacService, tx: Tx, actor: ActorContext) {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(SHIPMENT_DRAFT_PERMISSION))
    throw new CanonicalApiException(
      403,
      'FORBIDDEN_PERMISSION_REQUIRED',
      'Bạn không có quyền tạo hoặc sửa vận đơn'
    );
  return orderScopes(tx, actorSnapshot, permSet);
}

/**
 * Read follows the order read rule. A write also needs the order write rule (warehouse and branch
 * grants, never tenant-wide search) and a sender warehouse, which every shipment needs.
 */
export async function orderAccess(
  tx: Tx,
  merchant_id: string,
  scopes: OrderScopes,
  order: OrderRow
): Promise<Access> {
  const origin = await orderOrigin(tx, merchant_id, order);
  if (!orderInScope(scopes, origin)) return 'none';
  // No sender warehouse: none stored (null) or a stored one no shop row resolves to (''). Either way
  // an Owner's wildcard grant must not turn it into a write (D7).
  if (!origin.warehouse_id) return 'read';
  return orderInScope({ ...scopes, tenantWide: false }, origin) ? 'write' : 'read';
}

function size(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 1000
    ? value
    : null;
}

/** The content a new draft starts from. Invalid legacy dimensions are dropped (all or none). */
export function orderContent(
  order: Pick<
    Order,
    'declared_weight_g' | 'dimensions' | 'item_value' | 'cod_amount' | 'fee_payer' | 'note'
  >
): BaseContent {
  const raw = (order.dimensions ?? {}) as Record<string, unknown>;
  const dims = [size(raw.length), size(raw.width), size(raw.height)];
  const complete = dims.every((d) => d !== null);
  return {
    weight_gram: order.declared_weight_g,
    length_cm: complete ? dims[0] : null,
    width_cm: complete ? dims[1] : null,
    height_cm: complete ? dims[2] : null,
    declared_value_vnd: Number(order.item_value ?? 0),
    cod_vnd: Number(order.cod_amount),
    fee_payer: FEE_PAYERS.find((payer) => payer === order.fee_payer) ?? null,
    note: order.note?.trim() ? order.note : null,
  };
}

export function versionContent(row: ShipmentDraftVersion): DraftContent {
  return {
    weight_gram: row.weight_gram,
    length_cm: row.length_cm,
    width_cm: row.width_cm,
    height_cm: row.height_cm,
    declared_value_vnd: Number(row.declared_value_vnd),
    cod_vnd: Number(row.cod_vnd),
    fee_payer: FEE_PAYERS.find((payer) => payer === row.fee_payer) ?? 'SHOP',
    note: row.note,
  };
}

/** Columns of a version row; money is stored as BIGINT. */
export function versionData(content: DraftContent) {
  return {
    ...content,
    declared_value_vnd: BigInt(content.declared_value_vnd),
    cod_vnd: BigInt(content.cod_vnd),
  };
}

export function draftView(draft: ShipmentDraft, current: ShipmentDraftVersion): ShipmentDraftView {
  return {
    id: draft.id,
    source_order_id: draft.order_id,
    status: draft.status as ShipmentDraftView['status'],
    version: draft.version,
    ...versionContent(current),
    created_by: draft.created_by,
    created_at: draft.created_at.toISOString(),
    updated_by: draft.updated_by,
    updated_at: draft.updated_at.toISOString(),
  };
}
