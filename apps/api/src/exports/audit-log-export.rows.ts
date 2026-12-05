import { HttpStatus } from '@nestjs/common';
import type { ExportRowResult } from '@shipde/contracts';
import { resolveExportMaxRows } from '@shipde/config';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { authorizeAuditReader } from '../audit-log/audit-log-actor';
import {
  ACTION,
  ENTITY_TYPE,
  instantMicros,
  type AuditLogQuery,
} from '../audit-log/audit-log-query';
import { countRows, readPage } from '../audit-log/audit-log.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import type { CreateExportJobDto } from './exports.dto';
import { rowLimitNote } from './user-export.rows';

/** Filters an audit-log export accepts (D-A4b-3); dates are named like other masked date filters. */
export const AUDIT_EXPORT_FILTERS = ['entity_type', 'action', 'from_date', 'to_date', 'clamp'];

const HEADERS = [
  { key: 'id', label: 'Audit ID' },
  { key: 'occurred_at', label: 'Thời điểm' },
  { key: 'action', label: 'Hành động' },
  { key: 'entity_type', label: 'Loại đối tượng' },
  { key: 'entity_id', label: 'Mã đối tượng' },
  { key: 'actor_user_id', label: 'Người thực hiện' },
  { key: 'before', label: 'Trước' },
  { key: 'after', label: 'Sau' },
  { key: 'protected_changes', label: 'Có trường bị ẩn' },
];

const text = (filters: Record<string, unknown> | undefined, key: string) =>
  typeof filters?.[key] === 'string' ? (filters[key] as string) : undefined;

/** Field errors for the string filters' shapes and range; type errors come from the DTO loop. */
export function auditExportFilterErrors(filters: Record<string, unknown>): CanonicalFieldError[] {
  const errors: CanonicalFieldError[] = [];
  const err = (key: string, code: string, message: string) =>
    errors.push({ field: `filters.${key}`, code, message });
  for (const [key, rule] of [
    ['entity_type', ENTITY_TYPE],
    ['action', ACTION],
  ] as const) {
    const value = text(filters, key);
    if (value !== undefined && (value.length > rule.max || !rule.shape.test(value)))
      err(key, 'INVALID_FORMAT', `Bộ lọc ${key} không đúng định dạng`);
  }
  const bounds: (bigint | undefined)[] = [];
  for (const key of ['from_date', 'to_date']) {
    const value = text(filters, key);
    const micros = value === undefined ? undefined : instantMicros(value);
    if (value !== undefined && micros === undefined)
      err(key, 'INVALID_DATE_TIME', `Bộ lọc ${key} phải là thời điểm RFC 3339 hợp lệ`);
    bounds.push(micros);
  }
  const [from, to] = bounds;
  if (from !== undefined && to !== undefined && from >= to)
    err('to_date', 'INVALID_RANGE', 'Thời điểm kết thúc phải sau thời điểm bắt đầu');
  return errors;
}

/** The list route's query for a validated export request: every matching row, no cursor. */
function auditQuery(dto: CreateExportJobDto, limit: number): AuditLogQuery {
  const instant = (key: string) => {
    const value = text(dto.filters, key);
    const micros = value === undefined ? undefined : instantMicros(value);
    return value === undefined || micros === undefined ? null : { text: value, micros };
  };
  return {
    limit,
    entityType: text(dto.filters, 'entity_type') ?? null,
    action: text(dto.filters, 'action') ?? null,
    from: instant('from_date'),
    to: instant('to_date'),
    cursor: null,
  };
}

/** Throws the audit reader's own 401 or 403 unless the actor may read the shop's log now (D-A4b-1). */
export async function assertAuditExportReader(
  prisma: PrismaService,
  rbac: RbacService,
  actor: ActorContext
): Promise<void> {
  await prisma.$transaction((tx) => authorizeAuditReader(tx, rbac, actor), {
    isolationLevel: 'RepeatableRead',
  });
}

/** History lists audit-log jobs only while the reader rule passes; a 403 means "not listed". */
export async function canReadAuditExports(
  prisma: PrismaService,
  rbac: RbacService,
  actor: ActorContext
): Promise<boolean> {
  try {
    await assertAuditExportReader(prisma, rbac, actor);
    return true;
  } catch (err) {
    if (err instanceof CanonicalApiException && err.getStatus() === HttpStatus.FORBIDDEN)
      return false;
    throw err;
  }
}

/**
 * The reader rule, the count and the rows share one snapshot (D-A4b-2). The count runs first so an
 * over-limit request reads no row (D-A4b-5). Rows are newest first, in the list projection.
 */
export async function readAuditLogRows(
  prisma: PrismaService,
  rbac: RbacService,
  merchantId: string,
  actor: ActorContext,
  dto: CreateExportJobDto
) {
  const maxRows = resolveExportMaxRows();
  const query = auditQuery(dto, maxRows);
  const { items, truncationNote } = await prisma.$transaction(
    async (tx) => {
      const shop = await authorizeAuditReader(tx, rbac, { ...actor, merchantId });
      const truncationNote = rowLimitNote(await countRows(tx, shop, query), maxRows, dto);
      const { items } = await readPage(tx, shop, query);
      return { items, truncationNote };
    },
    { isolationLevel: 'RepeatableRead' }
  );
  const exportedRows = items.map((item) => ({
    ...item,
    before: item.before === null ? '' : JSON.stringify(item.before),
    after: item.after === null ? '' : JSON.stringify(item.after),
  }));
  const rowResults: ExportRowResult[] = items.map((item, i) => ({
    row_index: i + 1,
    entity_id: item.id,
    status: 'succeeded',
  }));
  return { headers: HEADERS, exportedRows, rowResults, truncationNote };
}
