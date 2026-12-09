import type { Import, Prisma, Warehouse } from '@prisma/client';
import { isValidWarehouseCode, WarehouseAuditEvent } from '@shipde/contracts';
import type { ReferenceHolder } from '../addresses/reference-store';
import { CanonicalApiException } from '../auth/auth.service';
import { assertWithinLimit } from '../auth/shop-limits';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  lockMerchantWarehouses,
  warehouseCodesOnCreate,
  warehouseCodesOnUpdate,
} from '../warehouses/warehouse-canonical';
import { validateCreateWarehouseDto } from '../warehouses/warehouses.dto';
import { blocked, MAX_PROMOTION_ROWS } from './branch-promotion-plan';
import { auditImport } from './import-audit';
import { effectiveScopes } from '../rbac/system-owner-scope';

function readObject(value: Prisma.JsonValue): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function warehouseData(value: Prisma.JsonValue, code: string | null) {
  const data = readObject(value);
  if (!code || !isValidWarehouseCode(code) || code !== data.code)
    blocked('Thiếu hoặc sai mã phạm vi kho hàng.');
  const { name, contact_name, contact_phone, address_line, district, city, ward } = data;
  const { status, is_default } = data;
  if (
    typeof name !== 'string' ||
    typeof contact_name !== 'string' ||
    typeof contact_phone !== 'string' ||
    typeof address_line !== 'string' ||
    typeof district !== 'string' ||
    typeof city !== 'string' ||
    (ward != null && (typeof ward !== 'string' || ward.length > 128)) ||
    district.length > 128 ||
    city.length > 128 ||
    (status != null && status !== 'ACTIVE' && status !== 'INACTIVE') ||
    (is_default != null && typeof is_default !== 'boolean')
  )
    blocked('Dữ liệu kho hàng không hợp lệ.');
  const pickup = {
    contact_name,
    contact_phone,
    address_line,
    district,
    city,
    ward: ward ?? undefined,
  };
  if (validateCreateWarehouseDto({ code, name, ...pickup }).length)
    blocked('Dữ liệu kho hàng không hợp lệ.');

  return {
    code: code.toUpperCase(),
    name,
    ...pickup,
    status: status?.toLowerCase(),
    is_default: is_default ?? undefined,
  };
}

const warehouseSelect = {
  id: true,
  code: true,
  status: true,
  is_default: true,
  ward: true,
  district: true,
  city: true,
  contact_email: true,
  postal_code: true,
} as const;
type Target = Pick<Warehouse, keyof typeof warehouseSelect>;
type Change = { row: number; data: ReturnType<typeof warehouseData>; existing?: Target };
const PAGE_SIZE = 500;

async function planWarehouses(tx: Prisma.TransactionClient, imp: Import, grants: string[]) {
  const scopes = new Set(grants);
  const allowed = (code: string, warehouse?: Target) =>
    scopes.has('*') ||
    scopes.has(warehouse?.code ?? code) ||
    (warehouse && scopes.has(warehouse.id));
  const tenant = { merchant_id: imp.merchant_id };
  if (imp.total_rows > MAX_PROMOTION_ROWS)
    blocked(`Mỗi lần áp dụng tối đa ${MAX_PROMOTION_ROWS} dòng.`);
  const changes = new Map<string, Change>();
  const denied = new Set<number>();
  let warnings = 0;
  let after = 0;
  let chosen: Change | undefined;
  for (;;) {
    const rows = await tx.importRow.findMany({
      where: { import_id: imp.id, import: tenant, row_number: { gt: after } },
      orderBy: { row_number: 'asc' },
      take: PAGE_SIZE,
      select: { normalized_data: true, scope_identifier: true, status: true, row_number: true },
    });
    if (!rows.length) break;
    const page = rows.map((row) => {
      if (row.status === 'WARNING') warnings++;
      else if (row.status !== 'VALID') blocked('Tệp chứa dòng chưa hợp lệ.');
      return {
        row: row.row_number,
        data: warehouseData(row.normalized_data, row.scope_identifier),
      };
    });
    const existing = await tx.warehouse.findMany({
      where: { ...tenant, code: { in: page.map((row) => row.data.code), mode: 'insensitive' } },
      select: warehouseSelect,
      take: page.length + 1,
    });
    const byCode = new Map(existing.map((warehouse) => [warehouse.code.toUpperCase(), warehouse]));
    if (byCode.size !== existing.length) blocked('Mã kho hàng không duy nhất.');
    for (const entry of page) {
      const { code, is_default } = entry.data;
      if (changes.has(code)) blocked('Trùng mã kho hàng trong tệp.');
      const change = { ...entry, existing: byCode.get(code) };
      if (!allowed(code, change.existing)) denied.add(entry.row);
      if (is_default) {
        if (chosen) blocked('Tệp chứa nhiều kho mặc định.');
        chosen = change;
      }
      changes.set(code, change);
    }
    if (changes.size > MAX_PROMOTION_ROWS)
      blocked(`Mỗi lần áp dụng tối đa ${MAX_PROMOTION_ROWS} dòng.`);
    after = rows[rows.length - 1].row_number;
    if (rows.length < PAGE_SIZE) break;
  }
  const totals = readObject(imp.control_totals);
  const counts = {
    total_rows: changes.size,
    valid_rows: changes.size - warnings,
    warning_rows: warnings,
    error_rows: 0,
  };
  for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
    if (!changes.size || imp[key] !== counts[key] || totals[key] !== counts[key])
      blocked('Tổng kiểm soát không khớp với các dòng đã xác thực.');
  }

  const defaults = await tx.warehouse.findMany({
    where: { ...tenant, is_default: true },
    take: 2,
    select: warehouseSelect,
  });
  if (defaults.length > 1) blocked('Nhiều kho mặc định hiện hữu.');
  const current = defaults[0];
  if (!chosen && !current && !(await tx.warehouse.count({ where: tenant }))) {
    chosen = [...changes.values()].find((change) => change.data.status !== 'inactive');
    if (!chosen) blocked('Kho mặc định phải đang hoạt động.');
  }
  const displaced = current && chosen && current.id !== chosen.existing?.id ? current : undefined;
  if (displaced && chosen && !allowed(displaced.code, displaced)) denied.add(chosen.row);
  if (denied.size) {
    throw new CanonicalApiException(
      403,
      'SCOPE_UNAUTHORIZED',
      'Dòng nằm ngoài phạm vi kho hàng.',
      false,
      undefined,
      [...denied]
        .sort((a, b) => a - b)
        .map((row) => ({
          field: `rows[${row}].scope_identifier`,
          code: 'SCOPE_UNAUTHORIZED',
          message: 'Ngoài phạm vi được cấp.',
        }))
    );
  }
  const retained = current && changes.get(current.code.toUpperCase());
  if (
    !chosen &&
    retained &&
    (retained.data.is_default === false || retained.data.status === 'inactive')
  )
    blocked('Cần chỉ định kho mặc định đang hoạt động thay thế.');
  if (chosen) {
    if ((chosen.data.status ?? chosen.existing?.status) === 'inactive')
      blocked('Kho mặc định phải đang hoạt động.');
    chosen.data.is_default = true;
  }
  return { changes, displaced, replacementRow: chosen?.row };
}

export async function applyWarehousePromotion(
  tx: Prisma.TransactionClient,
  reference: ReferenceHolder,
  imp: Import,
  actor: ActorContext,
  correlationId: string,
  clientIp?: string
) {
  const tenant = { merchant_id: imp.merchant_id };
  await lockMerchantWarehouses(tx, imp.merchant_id);
  const [user] = await tx.$queryRaw<
    { role: string; custom_role_id: string | null; warehouse_scopes: string[] }[]
  >`
    SELECT role, custom_role_id, warehouse_scopes FROM users
    WHERE merchant_id = ${imp.merchant_id}::uuid AND id = ${actor.userId}::uuid AND lower(status) = 'active'
    FOR SHARE
  `;
  const { changes, displaced, replacementRow } = await planWarehouses(
    tx,
    imp,
    // The system Owner is shop-wide; registration leaves their stored scopes empty.
    effectiveScopes(user, user?.warehouse_scopes)
  );
  const auditWarehouse = (
    warehouse: Pick<Target, 'id' | 'status' | 'is_default'>,
    row: number,
    before?: Target
  ) =>
    auditImport(
      tx,
      imp.merchant_id,
      actor,
      correlationId,
      clientIp,
      before ? WarehouseAuditEvent.WAREHOUSE_UPDATED : WarehouseAuditEvent.WAREHOUSE_CREATED,
      'warehouse',
      warehouse.id,
      {
        import_id: imp.id,
        revision: imp.revision,
        row_number: row,
        status: warehouse.status,
        is_default: warehouse.is_default,
      },
      before && { status: before.status, is_default: before.is_default }
    );

  const apply = async ({ row, data, existing }: Change) => {
    const codes = existing
      ? await warehouseCodesOnUpdate(reference, data, existing, null, tx)
      : await warehouseCodesOnCreate(reference, data, null, tx);
    const { code, name, status, is_default, ...pickup } = data;
    const address = {
      ...pickup,
      ward: pickup.ward ?? existing?.ward ?? null,
      contact_email: existing?.contact_email ?? null,
      postal_code: existing?.postal_code ?? null,
    };
    const payload = { name, status, is_default, ...pickup, address_json: address, ...codes };
    const warehouse = existing
      ? await tx.warehouse.update({
          where: { id_merchant_id: { id: existing.id, merchant_id: imp.merchant_id } },
          data: payload,
        })
      : await tx.warehouse.create({ data: { ...tenant, ...payload, code } });
    await auditWarehouse(warehouse, row, existing);
  };

  // FEAT-ADM-06 D5: rows that leave a warehouse active where none was take slots; rows that
  // deactivate one in the same import free them. Only a net addition is checked.
  const isActive = (status?: string | null) =>
    String(status ?? 'active').toLowerCase() === 'active';
  let adding = 0;
  for (const { data, existing } of changes.values()) {
    const was = existing ? isActive(existing.status) : false;
    const will = isActive(data.status ?? existing?.status);
    adding += Number(will) - Number(was);
  }
  if (adding > 0) await assertWithinLimit(tx, imp.merchant_id, 'max_warehouses', adding);

  if (displaced && replacementRow !== undefined) {
    const previous = changes.get(displaced.code.toUpperCase());
    if (previous) {
      previous.data.is_default = false;
      await apply(previous);
    } else {
      const warehouse = await tx.warehouse.update({
        where: { id_merchant_id: { id: displaced.id, merchant_id: imp.merchant_id } },
        data: { is_default: false },
      });
      await auditWarehouse(warehouse, replacementRow, displaced);
    }
  }
  for (const change of changes.values()) {
    if (displaced && change.existing?.id === displaced.id) continue;
    await apply(change);
  }
  return changes.size;
}
