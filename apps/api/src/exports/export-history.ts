import { Prisma } from '@prisma/client';
import {
  ExportJobStatus,
  type ExportFormat,
  type ExportJobSummary,
  type ExportResource,
} from '@shipde/contracts';
import { encodeHistoryCursor, type ExportHistoryQuery } from './export-history.query';
import { viewerJobFilters } from './export-job.view';

/** A stored job row as the history query selects it: no row results, metadata or file bytes. */
export interface ExportHistoryRow {
  id: string;
  user_id: string;
  resource: string;
  format: string;
  status: string;
  filters: unknown;
  total_rows: number;
  processed_rows: number;
  succeeded_rows: number;
  failed_rows: number;
  file_name: string | null;
  file_size_bytes: number | null;
  checksum_sha256: string | null;
  error_code: string | null;
  rule_version: string | null;
  /** created_at in UTC with microseconds, so the cursor never skips a row (D-A4-5). */
  created_at_us: string;
  completed_at: Date | null;
  expires_at: Date | null;
}

/** What the viewer may see now: the resources they can export and their PII permission. */
export interface ExportHistoryViewer {
  resources: ExportResource[];
  hasPiiUnmask: boolean;
}

type HistoryClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** Projects one row into a summary (D-A4-2, D-A4-3, D-A4-4). */
export function projectExportSummary(
  row: ExportHistoryRow,
  hasPiiUnmask: boolean
): ExportJobSummary {
  const filters = viewerJobFilters(row.filters, hasPiiUnmask);
  // Download refuses a file with unmasked PII unless the viewer holds pii:unmask.
  const stored = (row.filters as Record<string, unknown>) || {};
  const downloadable =
    row.status === ExportJobStatus.COMPLETED && (stored.__unmasked_pii === false || hasPiiUnmask);
  return {
    id: row.id,
    user_id: row.user_id,
    resource: row.resource as ExportResource,
    format: row.format as ExportFormat,
    status: row.status as ExportJobStatus,
    filters: Object.keys(filters).length > 0 ? (filters as ExportJobSummary['filters']) : undefined,
    total_rows: row.total_rows,
    processed_rows: row.processed_rows,
    succeeded_rows: row.succeeded_rows,
    failed_rows: row.failed_rows,
    file_name: row.file_name ?? undefined,
    file_size_bytes: row.file_size_bytes ?? undefined,
    checksum_sha256: row.checksum_sha256 ?? undefined,
    error_code: row.error_code ?? undefined,
    rule_version: row.rule_version ?? undefined,
    download_url: downloadable ? `/api/v1/exports/${row.id}/download` : undefined,
    created_at: new Date(row.created_at_us.slice(0, -4) + 'Z').toISOString(),
    completed_at: row.completed_at ? row.completed_at.toISOString() : undefined,
    expires_at: row.expires_at ? row.expires_at.toISOString() : undefined,
  };
}

/**
 * Reads one page of the merchant's retained export jobs for the viewer's exportable resources,
 * newest first, with a keyset cursor bound to the merchant and filters.
 */
export async function readExportHistory(
  db: HistoryClient,
  merchantId: string,
  viewer: ExportHistoryViewer,
  query: ExportHistoryQuery
): Promise<{ items: ExportJobSummary[]; next_cursor: string | null }> {
  if (viewer.resources.length === 0) return { items: [], next_cursor: null };
  const status = query.status ? Prisma.sql`AND status = ${query.status}` : Prisma.empty;
  const boundary = query.cursor
    ? Prisma.sql`AND (created_at, id) < (${query.cursor.time}::timestamptz, ${query.cursor.id}::uuid)`
    : Prisma.empty;
  // The (merchant_id, created_at) index serves the tenant predicate and the order.
  const rows = await db.$queryRaw<ExportHistoryRow[]>`
    SELECT id::text AS id, user_id::text AS user_id, resource, format, status, filters,
           total_rows, processed_rows, succeeded_rows, failed_rows, file_name, file_size_bytes,
           checksum_sha256, error_code, rule_version, completed_at, expires_at,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_us
      FROM export_jobs
     WHERE merchant_id = ${merchantId}::uuid
       AND resource IN (${Prisma.join(viewer.resources)})
       AND (expires_at IS NULL OR expires_at > now())
       ${status}
       ${boundary}
     ORDER BY created_at DESC, id DESC
     LIMIT ${query.limit + 1}`;
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((row) => projectExportSummary(row, viewer.hasPiiUnmask)),
    next_cursor:
      rows.length > query.limit && last
        ? encodeHistoryCursor(merchantId, query, last.created_at_us, last.id)
        : null,
  };
}
