import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  BulkActionType,
  BulkEntityType,
  BulkItemStatus,
  WarehouseAuditEvent,
  type BulkActionItemResult,
  type BulkActionResponseData,
} from '@shipde/contracts';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { assertWithinLimit } from '../auth/shop-limits';
import { orderScopes, type ScopeGrant } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';

/** Branches and warehouses: the shop entities FEAT-COM-03 A4 runs bulk actions on. */
export type ShopEntity = typeof BulkEntityType.BRANCHES | typeof BulkEntityType.WAREHOUSES;
/** The caller and its scope grant for the batch's entity, read under the tenant and actor locks. */
export type ShopActor = { userId: string; merchantId: string; grant: ScopeGrant };
type ShopRow = { id: string; status: string; is_default: boolean };

/**
 * Client IP as the single-row branch and warehouse routes store it (BR-WH-07, FEAT-ORG-02 audit
 * contract): the first 16 hex characters of its SHA-256, never the address itself.
 */
export function hashShopAuditIp(clientIp: string): string {
  return createHash('sha256')
    .update(clientIp || '127.0.0.1')
    .digest('hex')
    .substring(0, 16);
}

/** Per-entity names. Status values keep each table's spelling (branches upper, warehouses lower). */
export const SHOP_KINDS = {
  [BulkEntityType.BRANCHES]: {
    active: 'ACTIVE',
    inactive: 'INACTIVE',
    auditEntity: 'branch',
    activated: 'BRANCH_ACTIVATED',
    deactivated: 'BRANCH_DEACTIVATED',
    exported: 'BRANCHES_BULK_EXPORTED',
    defaultCode: 'CANNOT_DEACTIVATE_DEFAULT_BRANCH',
    defaultMessage: 'Không thể vô hiệu hóa chi nhánh mặc định',
    notFound: 'Chi nhánh không tồn tại hoặc không thuộc cửa hàng của bạn',
    outOfScope: 'Bạn không có quyền quản lý chi nhánh ngoài phạm vi được phân công',
  },
  [BulkEntityType.WAREHOUSES]: {
    active: 'active',
    inactive: 'inactive',
    auditEntity: 'warehouse',
    activated: WarehouseAuditEvent.WAREHOUSE_ACTIVATED,
    deactivated: WarehouseAuditEvent.WAREHOUSE_DEACTIVATED,
    exported: 'WAREHOUSES_BULK_EXPORTED',
    defaultCode: 'CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE',
    defaultMessage: 'Không thể vô hiệu hóa kho hàng mặc định',
    notFound: 'Kho hàng không tồn tại hoặc không thuộc cửa hàng của bạn',
    outOfScope: 'Bạn không có quyền quản lý kho hàng ngoài phạm vi được phân công',
  },
} as const;

export function isShopEntity(entity: string): entity is ShopEntity {
  return entity === BulkEntityType.BRANCHES || entity === BulkEntityType.WAREHOUSES;
}

/**
 * The caller's grant for the entity, decided exactly as orders/order-scope.ts decides it: the
 * system Owner is unscoped, everyone else holds the shop rows their store (branch) or warehouse
 * grants resolve to, by id or by code. An empty grant denies every row. The tenant-wide search
 * grant never applies, because these are writes and an export of the rows themselves.
 */
export async function shopGrant(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  entity: ShopEntity
): Promise<ScopeGrant> {
  const scopes = await orderScopes(tx, actor, new Set());
  return entity === BulkEntityType.BRANCHES ? scopes.branches : scopes.warehouses;
}

function failed(id: string, code: string, message: string): BulkActionItemResult {
  return { id, status: BulkItemStatus.FAILED, error: { code, message } };
}

/** Tenant and scope check for one row: foreign and missing ids get the same ITEM_NOT_FOUND. */
export function authorizeShopRow<T extends { id: string }>(
  actor: ShopActor,
  entity: ShopEntity,
  id: string,
  row: T | null | undefined
): { row: T } | { failure: BulkActionItemResult } {
  const kind = SHOP_KINDS[entity];
  if (!row) return { failure: failed(id, 'ITEM_NOT_FOUND', kind.notFound) };
  if (!actor.grant.all && !actor.grant.ids.includes(row.id)) {
    return { failure: failed(id, 'SCOPE_FORBIDDEN', kind.outOfScope) };
  }
  return { row };
}

const ROW_SELECT = { id: true, status: true, is_default: true } as const;

function readRow(
  tx: Prisma.TransactionClient,
  entity: ShopEntity,
  id: string,
  merchant_id: string
): Promise<ShopRow | null> {
  const where = { id, merchant_id };
  return entity === BulkEntityType.BRANCHES
    ? tx.branch.findFirst({ where, select: ROW_SELECT })
    : tx.warehouse.findFirst({ where, select: ROW_SELECT });
}

/**
 * Activates or deactivates one branch or warehouse (BR-COM03-09). The row is locked before it is
 * read, so its status and default flag cannot change between the checks and the update. A default
 * row is never deactivated. A row already in the requested status succeeds unchanged, without an
 * audit; every changed row gets one tenant-scoped audit with the actor and a UUID-only correlation.
 */
export async function executeShopItem(
  tx: Prisma.TransactionClient,
  actor: ShopActor,
  entity: ShopEntity,
  id: string,
  action: BulkActionType,
  clientIp: string,
  correlationId: string
): Promise<BulkActionItemResult> {
  const kind = SHOP_KINDS[entity];
  const merchant_id = actor.merchantId;
  if (entity === BulkEntityType.BRANCHES) {
    await tx.$queryRaw`SELECT id FROM branches WHERE id = ${id}::uuid AND merchant_id = ${merchant_id}::uuid FOR UPDATE`;
  } else {
    await tx.$queryRaw`SELECT id FROM warehouses WHERE id = ${id}::uuid AND merchant_id = ${merchant_id}::uuid FOR UPDATE`;
  }
  const authorized = authorizeShopRow(
    actor,
    entity,
    id,
    await readRow(tx, entity, id, merchant_id)
  );
  if ('failure' in authorized) return authorized.failure;
  const row = authorized.row;
  const activating = action === BulkActionType.ACTIVATE;
  if (!activating && row.is_default) return failed(id, kind.defaultCode, kind.defaultMessage);
  const status = activating ? kind.active : kind.inactive;
  if (row.status.toLowerCase() === status.toLowerCase()) {
    const note = activating ? 'ALREADY_ACTIVE' : 'ALREADY_INACTIVE';
    return { id, status: BulkItemStatus.SUCCEEDED, data: { id, status, note } };
  }
  // FEAT-ADM-06 D5: reactivating takes a slot; a full shop fails only this item.
  if (activating) {
    const key = entity === BulkEntityType.BRANCHES ? 'max_branches' : 'max_warehouses';
    try {
      await assertWithinLimit(tx, merchant_id, key);
    } catch (err) {
      if (err instanceof CanonicalApiException && err.code === 'SHOP_LIMIT_REACHED')
        return failed(
          id,
          err.code,
          (err.getResponse() as { error: { message: string } }).error.message
        );
      throw err;
    }
  }
  const where = { id, merchant_id };
  if (entity === BulkEntityType.BRANCHES) {
    await tx.branch.updateMany({ where, data: { status } });
  } else {
    await tx.warehouse.updateMany({ where, data: { status } });
  }
  await tx.auditLog.create({
    data: {
      merchant_id,
      user_id: actor.userId,
      action: activating ? kind.activated : kind.deactivated,
      entity_type: kind.auditEntity,
      entity_id: id,
      ip_address: hashShopAuditIp(clientIp),
      old_value: { status: row.status },
      new_value: { status, source: 'BULK' },
      reason: auditCorrelationReason(correlationId),
    },
  });
  return { id, status: BulkItemStatus.SUCCEEDED, data: { id, status } };
}

/** Keyed replay of a status batch: each stored outcome is re-checked against the current scope. */
export async function replayShopItems(
  tx: Prisma.TransactionClient,
  actor: ShopActor,
  entity: ShopEntity,
  cached: BulkActionResponseData
): Promise<BulkActionItemResult[]> {
  const results: BulkActionItemResult[] = [];
  for (const item of cached.results) {
    const row = await readRow(tx, entity, item.id, actor.merchantId);
    const authorized = authorizeShopRow(actor, entity, item.id, row);
    results.push('failure' in authorized ? authorized.failure : item);
  }
  return results;
}
