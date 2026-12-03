import type { Prisma } from '@prisma/client';
import {
  BulkEntityType,
  BulkItemStatus,
  type BulkActionItemResult,
  type BulkActionResponseData,
} from '@shipde/contracts';
import { auditCorrelationId } from '../audit/audit-correlation';
import { maskedContact } from './bulk-audit';
import { csvCell, maskedName } from './bulk-export';
import {
  authorizeShopRow,
  hashShopAuditIp,
  SHOP_KINDS,
  type ShopActor,
  type ShopEntity,
} from './bulk-shop.executor';

/**
 * Column order of the branch and warehouse exports (FEAT-COM-03 A4, AC-COM-03-12). Shop names,
 * codes and cities are business data and stay readable. Personal contacts are masked: phone
 * numbers through the bulk audit mask and the warehouse contact person's name to one initial per
 * word. Street addresses are left out.
 */
export const BRANCH_EXPORT_HEADERS = [
  'id',
  'name',
  'code',
  'phone_masked',
  'status',
  'is_default',
  'created_at',
] as const;
export const WAREHOUSE_EXPORT_HEADERS = [
  'id',
  'name',
  'code',
  'contact_name_masked',
  'contact_phone_masked',
  'district',
  'city',
  'status',
  'is_default',
  'created_at',
] as const;

const BRANCH_SELECT = {
  id: true,
  name: true,
  code: true,
  phone: true,
  status: true,
  is_default: true,
  created_at: true,
} as const;
const WAREHOUSE_SELECT = {
  id: true,
  name: true,
  code: true,
  contact_name: true,
  contact_phone: true,
  district: true,
  city: true,
  status: true,
  is_default: true,
  created_at: true,
} as const;
type BranchRow = Prisma.BranchGetPayload<{ select: typeof BRANCH_SELECT }>;
type WarehouseRow = Prisma.WarehouseGetPayload<{ select: typeof WAREHOUSE_SELECT }>;

function branchLine(row: BranchRow): string[] {
  const { id, name, code, phone, status, is_default, created_at } = row;
  return [
    id,
    name,
    code,
    maskedContact(phone),
    status,
    String(is_default),
    created_at.toISOString(),
  ];
}

function warehouseLine(row: WarehouseRow): string[] {
  return [
    row.id,
    row.name,
    row.code,
    maskedName(row.contact_name),
    maskedContact(row.contact_phone),
    row.district,
    row.city,
    row.status,
    String(row.is_default),
    row.created_at.toISOString(),
  ];
}

async function readRows(
  tx: Prisma.TransactionClient,
  entity: ShopEntity,
  merchant_id: string,
  ids: string[]
): Promise<Map<string, string[]>> {
  const where = { merchant_id, id: { in: ids } };
  const lines =
    entity === BulkEntityType.BRANCHES
      ? (await tx.branch.findMany({ where, select: BRANCH_SELECT })).map(
          (row) => [row.id, branchLine(row)] as const
        )
      : (await tx.warehouse.findMany({ where, select: WAREHOUSE_SELECT })).map(
          (row) => [row.id, warehouseLine(row)] as const
        );
  return new Map(lines);
}

/**
 * Exports the selected branches or warehouses the caller may manage, from one tenant-scoped read,
 * so each item's scope check and its CSV line use the same row. A replay (`cached`) re-reads only
 * the items that succeeded before and re-checks them against the caller's current scope; an item
 * now outside it fails and is left out of the CSV. Stored results never hold row data.
 */
export async function exportShopRows(
  tx: Prisma.TransactionClient,
  actor: ShopActor,
  entity: ShopEntity,
  ids: string[],
  cached?: BulkActionResponseData
): Promise<{ results: BulkActionItemResult[]; csv: string }> {
  const targetIds = cached
    ? cached.results.filter((item) => item.status === BulkItemStatus.SUCCEEDED).map((i) => i.id)
    : ids;
  const rows = await readRows(tx, entity, actor.merchantId, targetIds);
  const header =
    entity === BulkEntityType.BRANCHES ? BRANCH_EXPORT_HEADERS : WAREHOUSE_EXPORT_HEADERS;
  const lines: string[] = [header.join(',')];
  const outcomes = new Map<string, BulkActionItemResult>();
  for (const id of targetIds) {
    const cells = rows.get(id);
    const authorized = authorizeShopRow(actor, entity, id, cells && { id });
    if ('failure' in authorized) {
      outcomes.set(id, authorized.failure);
      continue;
    }
    outcomes.set(id, { id, status: BulkItemStatus.SUCCEEDED });
    lines.push((cells as string[]).map(csvCell).join(','));
  }
  const results = cached
    ? cached.results.map((item) => outcomes.get(item.id) ?? item)
    : ids.map((id) => outcomes.get(id) as BulkActionItemResult);
  return { results, csv: `${lines.join('\r\n')}\r\n` };
}

/** One audit row per delivered export, replays included; it names the rows by UUID only. */
export function auditShopExport(
  tx: Prisma.TransactionClient,
  actor: ShopActor,
  entity: ShopEntity,
  data: BulkActionResponseData,
  replay: boolean,
  clientIp: string,
  correlationId: string
) {
  return tx.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      action: SHOP_KINDS[entity].exported,
      entity_type: 'BulkActionBatch',
      entity_id: data.batch_id,
      ip_address: hashShopAuditIp(clientIp),
      new_value: {
        exported_ids: data.succeeded_ids,
        row_count: data.success_count,
        failure_count: data.failure_count,
        replay,
        correlation_id: auditCorrelationId(correlationId),
      },
    },
  });
}
