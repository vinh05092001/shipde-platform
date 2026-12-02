import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ExportErrorCode, type ExportRowResult } from '@shipde/contracts';
import { resolveExportMaxRows } from '@shipde/config';
import { maskIdentifier } from '../invitations/invitations.service';
import { WarehousesService } from '../warehouses/warehouses.service';
import { isUuid } from '../branches/branches.service';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { CreateExportJobDto } from './exports.dto';
import { rowLimitNote } from './user-export.rows';

const HEADERS = [
  { key: 'id', label: 'Warehouse ID' },
  { key: 'code', label: 'Mã kho' },
  { key: 'name', label: 'Tên kho' },
  { key: 'status', label: 'Trạng thái' },
  { key: 'is_default', label: 'Kho mặc định' },
  { key: 'contact_name', label: 'Người liên hệ' },
  { key: 'contact_phone', label: 'Số điện thoại' },
  { key: 'contact_email', label: 'Email' },
  { key: 'address_line', label: 'Địa chỉ' },
  { key: 'ward', label: 'Phường/Xã' },
  { key: 'district', label: 'Quận/Huyện' },
  { key: 'city', label: 'Tỉnh/Thành phố' },
  { key: 'created_at', label: 'Ngày tạo' },
];
const SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  is_default: true,
  contact_name: true,
  contact_phone: true,
  contact_email: true,
  address_line: true,
  ward: true,
  district: true,
  city: true,
  created_at: true,
} satisfies Prisma.WarehouseSelect;

/**
 * The query-side form of WarehousesService.hasWarehouseAccess: a scope entry matches a
 * warehouse by id or code, '*' matches all, and an empty scope list matches nothing.
 * Only canonical lowercase UUIDs are compared with the id column, so a malformed entry
 * never reaches PostgreSQL and the match stays as exact as the in-memory check.
 */
export function warehouseScopeWhere(
  merchantId: string,
  scopes: string[],
  status?: string
): Prisma.WarehouseWhereInput {
  const where: Prisma.WarehouseWhereInput = { merchant_id: merchantId };
  if (status !== undefined) where.status = status;
  if (scopes.includes('*')) return where;
  const ids = scopes.filter((s) => isUuid(s) && s === s.trim().toLowerCase());
  return { ...where, OR: [{ id: { in: ids } }, { code: { in: scopes } }] };
}

export async function readWarehouseRows(
  prisma: PrismaService,
  merchantId: string,
  actor: ActorContext,
  dto: CreateExportJobDto,
  hasPiiUnmask: boolean
) {
  const access = new WarehousesService(prisma);
  // Live scopes from the database, read inside the session merchant.
  const scopes = await access.getActorWarehouseScopes({ ...actor, merchantId });
  const status = typeof dto.filters?.status === 'string' ? dto.filters.status : undefined;
  const maxRows = resolveExportMaxRows();
  const tenantWhere = warehouseScopeWhere(merchantId, ['*'], status);
  const total = await prisma.warehouse.count({ where: tenantWhere });
  const truncationNote = rowLimitNote(total, maxRows, dto);

  const scopedWhere = warehouseScopeWhere(merchantId, scopes, status);
  const inScope = scopes.length ? await prisma.warehouse.count({ where: scopedWhere }) : 0;
  const found = scopes.length
    ? await prisma.warehouse.findMany({
        where: scopedWhere,
        select: SELECT,
        take: maxRows,
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      })
    : [];
  const permitted = found.filter((w) => access.hasWarehouseAccess(scopes, w));

  const exportedRows = permitted.map((w) => ({
    ...w,
    contact_phone: hasPiiUnmask ? w.contact_phone : maskIdentifier(w.contact_phone),
    contact_email: hasPiiUnmask ? w.contact_email || '' : maskIdentifier(w.contact_email),
    created_at: w.created_at.toISOString(),
  }));
  const rowResults: ExportRowResult[] = permitted.map((w, i) => ({
    row_index: i + 1,
    entity_id: w.id,
    status: 'succeeded',
  }));
  // Out-of-scope rows are counted, never loaded: no id, code or contact leaves the query.
  const forbidden = Math.min(total - inScope, maxRows - rowResults.length);
  for (let i = 0; i < forbidden; i++) {
    rowResults.push({
      row_index: rowResults.length + 1,
      status: 'skipped',
      error_code: ExportErrorCode.SCOPE_FORBIDDEN,
      error_message: 'Kho hàng nằm ngoài phạm vi kho được phân công',
    });
  }
  return { headers: HEADERS, exportedRows, rowResults, truncationNote };
}

/**
 * A warehouse file may be downloaded only while the viewer's live scopes still cover every
 * exported warehouse. Missing rows count as uncovered unless the viewer holds '*'.
 */
export async function assertWarehouseDownloadScope(
  prisma: PrismaService,
  merchantId: string,
  actor: ActorContext,
  rowResults: unknown
): Promise<void> {
  const ids = ((rowResults as ExportRowResult[] | null) ?? [])
    .filter((r) => r.status === 'succeeded' && typeof r.entity_id === 'string')
    .map((r) => r.entity_id as string);
  const access = new WarehousesService(prisma);
  const scopes = await access.getActorWarehouseScopes({ ...actor, merchantId });
  if (scopes.includes('*') || ids.length === 0) return;
  const rows = await prisma.warehouse.findMany({
    where: { merchant_id: merchantId, id: { in: ids } },
    select: { id: true, code: true },
  });
  if (rows.length === ids.length && rows.every((w) => access.hasWarehouseAccess(scopes, w))) return;
  throw new CanonicalApiException(
    HttpStatus.FORBIDDEN,
    ExportErrorCode.SCOPE_FORBIDDEN,
    'Tệp xuất chứa kho hàng ngoài phạm vi kho hiện được phân công'
  );
}
