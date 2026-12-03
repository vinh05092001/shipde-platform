import type { Prisma } from '@prisma/client';
import type { ListImportsDto, ListImportRowsDto } from './imports.dto';
import { branchTemplate } from './imports.constants';
import { findImport } from './import-detail';
import { generateCsv, spreadsheetSafe } from './imports.parser';
const EXPORT_PAGE_SIZE = 500;
export async function listImports(
  db: Prisma.TransactionClient,
  merchantId: string,
  filter: ListImportsDto,
  correlationId?: string
): Promise<{ data: any[]; meta: any }> {
  const where: Prisma.ImportWhereInput = { merchant_id: merchantId, template_type: 'branches' };
  if (filter.template_type) {
    branchTemplate(filter.template_type);
  }
  if (filter.status) {
    where.status = filter.status;
  }

  const limit = Math.min(Math.max(filter.limit || 20, 1), 100);
  const offset = Math.max(filter.offset || 0, 0);

  const [items, total] = await Promise.all([
    db.import.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { revision: 'desc' }],
      take: limit,
      skip: offset,
    }),
    db.import.count({ where }),
  ]);

  return {
    data: items.map((imp) => ({
      id: imp.id,
      merchant_id: imp.merchant_id,
      template_type: imp.template_type,
      file_name: imp.file_name,
      file_size: imp.file_size,
      file_hash: imp.file_hash,
      mime_type: imp.mime_type,
      status: imp.status,
      revision: imp.revision,
      total_rows: imp.total_rows,
      valid_rows: imp.valid_rows,
      error_rows: imp.error_rows,
      warning_rows: imp.warning_rows,
      control_totals: imp.control_totals,
      promoted_at: imp.promoted_at?.toISOString() ?? null,
      promoted_by_user_id: imp.promoted_by_user_id ?? null,
      created_at: imp.created_at.toISOString(),
      updated_at: imp.updated_at.toISOString(),
    })),
    meta: {
      correlation_id: correlationId || '',
      total,
    },
  };
}

/**
 * Returns paginated rows for an import with optional status filter.
 */
export async function listImportRows(
  db: Prisma.TransactionClient,
  importId: string,
  merchantId: string,
  filter: ListImportRowsDto,
  correlationId?: string
): Promise<{ data: any[]; meta: any }> {
  await findImport(db, merchantId, importId);

  const where: Prisma.ImportRowWhereInput = {
    import_id: importId,
    import: { merchant_id: merchantId },
  };
  if (filter.status) {
    where.status = filter.status;
  }

  const limit = Math.min(Math.max(filter.limit || 50, 1), 200);
  const page = Math.max(filter.page || 1, 1);
  const skip = (page - 1) * limit;

  const [rows, total] = await Promise.all([
    db.importRow.findMany({
      where,
      orderBy: { row_number: 'asc' },
      take: limit,
      skip,
    }),
    db.importRow.count({ where }),
  ]);

  return {
    data: rows.map((r) => ({
      id: r.id,
      import_id: r.import_id,
      row_number: r.row_number,
      raw_data: r.raw_data,
      normalized_data: r.normalized_data,
      status: r.status,
      scope_identifier: r.scope_identifier,
      issues: r.issues_json || [],
      issues_json: r.issues_json || [],
      created_at: r.created_at.toISOString(),
    })),
    meta: {
      correlation_id: correlationId || '',
      total,
      page,
      limit,
    },
  };
}

/**
 * Generates CSV issue report for all invalid and warning rows.
 */
export async function exportIssuesCsv(
  db: Prisma.TransactionClient,
  importId: string,
  merchantId: string,
  correlationId?: string
): Promise<string> {
  await findImport(db, merchantId, importId);

  const exportRows: Record<string, string>[] = [];
  // Page through issue rows, reading only the report columns (no raw or normalized payloads).
  for (let afterRow = 0; ; ) {
    const page = await db.importRow.findMany({
      where: {
        import_id: importId,
        import: { merchant_id: merchantId },
        status: { in: ['ERROR', 'WARNING'] },
        row_number: { gt: afterRow },
      },
      orderBy: { row_number: 'asc' },
      take: EXPORT_PAGE_SIZE,
      select: { row_number: true, scope_identifier: true, status: true, issues_json: true },
    });
    for (const r of page) {
      for (const issue of (r.issues_json as any[]) || []) {
        exportRows.push({
          Dòng: String(r.row_number),
          'Mã định danh': spreadsheetSafe(r.scope_identifier),
          'Trạng thái': spreadsheetSafe(r.status),
          Trường: spreadsheetSafe(issue.field),
          'Mã lỗi': spreadsheetSafe(issue.code),
          'Mức độ': spreadsheetSafe(issue.severity),
          'Mô tả chi tiết': spreadsheetSafe(issue.message),
        });
      }
    }
    if (page.length < EXPORT_PAGE_SIZE) break;
    afterRow = page[page.length - 1].row_number;
  }

  const headers = [
    'Dòng',
    'Mã định danh',
    'Trạng thái',
    'Trường',
    'Mã lỗi',
    'Mức độ',
    'Mô tả chi tiết',
  ];
  return generateCsv(headers, exportRows);
}
