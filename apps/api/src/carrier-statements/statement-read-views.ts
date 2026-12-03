import type {
  CarrierStatementImport as ImportRow,
  CarrierStatementImportLine as LineRow,
} from '@prisma/client';
import type { CarrierStatementImportSummary, CarrierStatementLine } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { FEE_COLUMNS } from './statement-lines';

const LINE_STATUSES = new Set(['VALID', 'WARNING', 'ERROR']);
const IMPORT_STATUSES = new Set(['STAGED', 'BLOCKED']);
const SEVERITIES = new Set(['BLOCKING', 'WARNING']);
const MAX_VND = BigInt(Number.MAX_SAFE_INTEGER);

/** D17: stored data that breaks the A1 invariants is never shown; a non-retryable 500 instead. */
export function corrupt(): never {
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu bảng kê không hợp lệ', false);
}

/** Integer VND from BIGINT: only 0..MAX_SAFE_INTEGER becomes a JSON number (never rounded). */
export function vnd(value: bigint | null): number | null {
  if (value === null) return null;
  if (value < 0n || value > MAX_VND) corrupt();
  return Number(value);
}

function issues(value: unknown): CarrierStatementLine['issues'] {
  if (value === null) return [];
  if (!Array.isArray(value)) corrupt();
  return value.map((issue: unknown) => {
    if (!issue || typeof issue !== 'object' || Array.isArray(issue)) corrupt();
    const { field, code, severity } = issue as Record<string, unknown>;
    if (typeof field !== 'string' || typeof code !== 'string' || typeof severity !== 'string') {
      corrupt();
    }
    if (!SEVERITIES.has(severity)) corrupt();
    return { field, code, severity: severity as 'BLOCKING' | 'WARNING' };
  });
}

function rawPayload(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) corrupt();
  const out: Record<string, string> = {};
  for (const [key, cell] of Object.entries(value)) {
    if (typeof cell !== 'string') corrupt();
    out[key] = cell;
  }
  return out;
}

/** One stored line with its normalized values, raw cells, raw hash and issues (lineage). */
export function lineView(row: LineRow): CarrierStatementLine {
  if (!LINE_STATUSES.has(row.status)) corrupt();
  const fees = Object.fromEntries(FEE_COLUMNS.map((f) => [f, vnd(row[f])])) as Record<
    (typeof FEE_COLUMNS)[number],
    number | null
  >;
  return {
    row_number: row.row_number,
    status: row.status as CarrierStatementLine['status'],
    waybill: row.waybill,
    source_order_id: row.source_order_id,
    batch_ref: row.batch_ref,
    reported_on: row.reported_on ? row.reported_on.toISOString().slice(0, 10) : null,
    cod_vnd: vnd(row.cod_vnd),
    ...fees,
    fee_total_vnd: vnd(row.fee_total_vnd),
    charged_weight_g: row.charged_weight_g,
    raw_sha256: row.raw_sha256,
    raw_payload: rawPayload(row.raw_payload),
    issues: issues(row.issues),
  };
}

/** An import in a list: every stored column except the tenant and the private storage path. */
export function importSummary(row: ImportRow): CarrierStatementImportSummary {
  if (!IMPORT_STATUSES.has(row.status) || !Array.isArray(row.batches)) corrupt();
  const { merchant_id: _tenant, storage_path: _path, ...stored } = row;
  return {
    ...stored,
    status: row.status as CarrierStatementImportSummary['status'],
    batches: row.batches as unknown as CarrierStatementImportSummary['batches'],
    created_at: row.created_at.toISOString(),
  };
}
