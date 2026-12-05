import type { Import, Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { IMPORT_TEMPLATE_TYPES, TEMPLATE_DEFINITIONS } from './imports.constants';
const REVISION_HISTORY_LIMIT = 20;
export async function findImport(db: Prisma.TransactionClient, merchantId: string, id: string) {
  const imp = await db.import.findFirst({
    where: { id, merchant_id: merchantId, template_type: { in: [...IMPORT_TEMPLATE_TYPES] } },
  });
  if (!imp)
    throw new CanonicalApiException(
      404,
      'IMPORT_NOT_FOUND',
      'Không tìm thấy bản ghi nhập khẩu trong cửa hàng này',
      false
    );
  return imp;
}
export async function formatImportDetail(
  db: Prisma.TransactionClient,
  imp: Import,
  correlationId?: string
) {
  const previewRows = await db.importRow.findMany({
    where: { import_id: imp.id, import: { merchant_id: imp.merchant_id } },
    orderBy: { row_number: 'asc' },
    take: 20,
  });

  const allRevisions = await db.import.findMany({
    where: {
      merchant_id: imp.merchant_id,
      template_type: imp.template_type,
    },
    orderBy: { revision: 'desc' },
    take: REVISION_HISTORY_LIMIT,
    select: {
      id: true,
      merchant_id: true,
      template_type: true,
      file_name: true,
      file_size: true,
      file_hash: true,
      mime_type: true,
      status: true,
      revision: true,
      total_rows: true,
      valid_rows: true,
      error_rows: true,
      warning_rows: true,
      promoted_at: true,
      promoted_by_user_id: true,
      created_at: true,
      updated_at: true,
    },
  });

  // Actual mapping metadata: prefer the source-header mapping captured from the uploaded
  // file (persisted on the import record during parsing); fall back to the canonical
  // template definition only for legacy records created before mapping was captured.
  // Earlier revisions stored just the source columns; the public mapping stays an array.
  const stored = imp.header_mapping;
  const columns = Array.isArray(stored)
    ? stored
    : stored && typeof stored === 'object' && Array.isArray(stored.columns)
      ? stored.columns
      : null;
  let mapping: Array<Record<string, any>>;
  if (columns?.length) {
    mapping = columns.map((m: any) => ({
      col: m.source_header || m.header || m.field,
      field: m.field,
      header: m.source_header || m.header || null,
      required: Boolean(m.required),
      rule: m.rule || (m.required ? 'Bắt buộc' : 'Tùy chọn'),
      description: m.description || '',
      recognized: Boolean(m.recognized),
    }));
  } else {
    const template = TEMPLATE_DEFINITIONS[imp.template_type];
    mapping = template
      ? template.columns.map((col) => ({
          col: col.key,
          field: col.key,
          header: col.header,
          required: Boolean(col.required),
          rule: col.required ? 'Bắt buộc' : 'Tùy chọn',
          description: col.description || '',
        }))
      : [];
  }

  return {
    data: {
      import: {
        id: imp.id,
        merchant_id: imp.merchant_id,
        template_type: imp.template_type,
        file_name: imp.file_name,
        file_size: imp.file_size,
        file_hash: imp.file_hash,
        mime_type: imp.mime_type,
        storage_path: imp.storage_path,
        status: imp.status,
        revision: imp.revision,
        idempotency_key: imp.idempotency_key,
        total_rows: imp.total_rows,
        valid_rows: imp.valid_rows,
        error_rows: imp.error_rows,
        warning_rows: imp.warning_rows,
        control_totals: imp.control_totals,
        header_mapping: columns,
        mapping,
        created_by_user_id: imp.created_by_user_id,
        promoted_at: imp.promoted_at?.toISOString() ?? null,
        promoted_by_user_id: imp.promoted_by_user_id ?? null,
        created_at:
          imp.created_at?.toISOString?.() ||
          (imp.created_at ? new Date(imp.created_at).toISOString() : new Date().toISOString()),
        updated_at:
          imp.updated_at?.toISOString?.() ||
          (imp.updated_at ? new Date(imp.updated_at).toISOString() : new Date().toISOString()),
      },
      mapping,
      preview_rows: previewRows.map((r: any) => ({
        id: r.id,
        import_id: r.import_id,
        row_number: r.row_number,
        raw_data: r.raw_data,
        normalized_data: r.normalized_data,
        status: r.status,
        scope_identifier: r.scope_identifier,
        issues: r.issues_json || [],
        created_at: r.created_at.toISOString(),
      })),
      revisions: allRevisions.map((rev: any) => ({
        ...rev,
        created_at: rev.created_at.toISOString(),
        updated_at: rev.updated_at.toISOString(),
      })),
    },
    meta: {
      correlation_id: correlationId || '',
      timestamp: new Date().toISOString(),
    },
  };
}
