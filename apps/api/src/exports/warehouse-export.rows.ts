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
  const status = typeof dto.filters?.status === 'string' ? dto.filters.status : undefined;
  const maxRows = resolveExportMaxRows();
  // Scopes, both counts and the rows share one snapshot, so a concurrent status or scope change
  // cannot turn an in-scope warehouse into a SCOPE_FORBIDDEN row.
  const { scopes, total, inScope, found, truncationNote } = await prisma.$transaction(
    async (tx) => {
      // Live scopes from the database, read inside the session merchant.
      const scopes = await new WarehousesService(tx as PrismaService).getActorWarehouseScopes({
        ...actor,
        merchantId,
      });
      const total = await tx.warehouse.count({
        where: warehouseScopeWhere(merchantId, ['*'], status),
      });
      // Reject an over-limit request before any warehouse row is loaded.
      const truncationNote = rowLimitNote(total, maxRows, dto);
      if (!scopes.length) return { scopes, total, inScope: 0, found: [], truncationNote };
      const scopedWhere = warehouseScopeWhere(merchantId, scopes, status);
      const inScope = await tx.warehouse.count({ where: scopedWhere });
      const found = await tx.warehouse.findMany({
        where: scopedWhere,
        select: SELECT,
        take: maxRows,
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      });
      return { scopes, total, inScope, found, truncationNote };
    },
    { isolationLevel: 'RepeatableRead' }
  );
  const access = new WarehousesService(prisma);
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
 * Exported warehouse ids the viewer's live scopes no longer cover, read on one snapshot.
 * A warehouse that no longer exists counts as uncovered unless the viewer holds '*'.
 */
async function uncoveredWarehouseIds(
  prisma: PrismaService,
  merchantId: string,
  actor: ActorContext,
  rowResults: ExportRowResult[]
): Promise<Set<string>> {
  const ids = rowResults
    .filter((r) => r.status === 'succeeded' && typeof r.entity_id === 'string')
    .map((r) => r.entity_id as string);
  if (ids.length === 0) return new Set();
  const access = new WarehousesService(prisma);
  const { scopes, rows } = await prisma.$transaction(
    async (tx) => {
      const scopes = await new WarehousesService(tx as PrismaService).getActorWarehouseScopes({
        ...actor,
        merchantId,
      });
      const rows = scopes.includes('*')
        ? []
        : await tx.warehouse.findMany({
            where: { merchant_id: merchantId, id: { in: ids } },
            select: { id: true, code: true },
          });
      return { scopes, rows };
    },
    { isolationLevel: 'RepeatableRead' }
  );
  if (scopes.includes('*')) return new Set();
  const covered = new Set(
    rows.filter((w) => access.hasWarehouseAccess(scopes, w)).map((w) => w.id)
  );
  return new Set(ids.filter((id) => !covered.has(id)));
}

/**
 * GET /exports/{id} and keyed replay show a warehouse row's entity_id only while the viewer's live
 * scopes cover it, the same check download applies. An uncovered row keeps its status, without id.
 */
export async function redactWarehouseRowResults(
  prisma: PrismaService,
  merchantId: string,
  actor: ActorContext,
  rowResults: unknown
): Promise<ExportRowResult[] | null> {
  const rows = (rowResults as ExportRowResult[] | null) ?? null;
  if (!rows) return rows;
  const uncovered = await uncoveredWarehouseIds(prisma, merchantId, actor, rows);
  if (uncovered.size === 0) return rows;
  return rows.map((r) => {
    if (!r.entity_id || !uncovered.has(r.entity_id)) return r;
    const { entity_id: _hidden, ...rest } = r;
    return rest;
  });
}

/**
 * A warehouse file may be downloaded only while the viewer's live scopes still cover every
 * exported warehouse.
 */
export async function assertWarehouseDownloadScope(
  prisma: PrismaService,
  merchantId: string,
  actor: ActorContext,
  rowResults: unknown
): Promise<void> {
  const rows = (rowResults as ExportRowResult[] | null) ?? [];
  if ((await uncoveredWarehouseIds(prisma, merchantId, actor, rows)).size === 0) return;
  throw new CanonicalApiException(
    HttpStatus.FORBIDDEN,
    ExportErrorCode.SCOPE_FORBIDDEN,
    'Tệp xuất chứa kho hàng ngoài phạm vi kho hiện được phân công'
  );
}
