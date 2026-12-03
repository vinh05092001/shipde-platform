import type {
  CarrierStatementImport as ImportRow,
  CarrierStatementImportLine as LineRow,
} from '@prisma/client';
import type { CarrierStatementImportSummary, CarrierStatementLine } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { FEE_COLUMNS } from './statement-lines';

type LineIssue = CarrierStatementLine['issues'][number];
type CarrierStatementBatch = CarrierStatementImportSummary['batches'][number];

const LINE_STATUSES = new Set(['VALID', 'WARNING', 'ERROR']);
const IMPORT_STATUSES = new Set(['STAGED', 'BLOCKED']);
const SEVERITIES = new Set(['BLOCKING', 'WARNING']);
const CONTROL_STATUSES = new Set(['MATCHED', 'MISMATCH', 'UNVERIFIABLE']);
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_VND = BigInt(Number.MAX_SAFE_INTEGER);
const ISSUE_KEYS = ['code', 'field', 'severity'];
const BATCH_KEYS = [
  'batch_ref',
  'cod_total_vnd',
  'control_status',
  'declared_cod_total_vnd',
  'declared_fee_total_vnd',
  'fee_total_vnd',
  'line_count',
];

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

/** A safe integer >= min (INTEGER columns and JSONB numbers alike). */
function int(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) corrupt();
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value === '') corrupt();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: Set<string>): T {
  if (typeof value !== 'string' || !allowed.has(value)) corrupt();
  return value as T;
}

function iso(value: Date, length = 24): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) corrupt();
  return value.toISOString().slice(0, length);
}

/** A plain JSON object whose keys are exactly `keys` (closed response schemas). */
function closed(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) corrupt();
  const own = Object.keys(value).sort();
  if (own.length !== keys.length || own.some((k, i) => k !== keys[i])) corrupt();
  return value as Record<string, unknown>;
}

/** CarrierStatementBatch[] from the JSONB `batches` column, exactly as the A1 writer stores it. */
export function storedBatches(value: unknown): CarrierStatementBatch[] {
  if (!Array.isArray(value)) corrupt();
  return value.map((item: unknown) => {
    const b = closed(item, BATCH_KEYS);
    const declared = (v: unknown) => (v === null ? null : int(v, 0));
    return {
      batch_ref: text(b.batch_ref),
      line_count: int(b.line_count, 1),
      cod_total_vnd: int(b.cod_total_vnd, 0),
      fee_total_vnd: int(b.fee_total_vnd, 0),
      declared_cod_total_vnd: declared(b.declared_cod_total_vnd),
      declared_fee_total_vnd: declared(b.declared_fee_total_vnd),
      control_status: oneOf(b.control_status, CONTROL_STATUSES),
    };
  });
}

/**
 * The JSONB `issues` of a line with its stored status. The writer stores NULL on a VALID line and a
 * non-empty array otherwise, and derives the status from the issues: ERROR iff one is BLOCKING.
 */
export function storedIssues(status: string, value: unknown): LineIssue[] {
  oneOf(status, LINE_STATUSES);
  if (status === 'VALID') {
    if (value !== null) corrupt();
    return [];
  }
  if (!Array.isArray(value) || value.length === 0) corrupt();
  const issues = value.map((item: unknown) => {
    const i = closed(item, ISSUE_KEYS);
    return {
      field: text(i.field),
      code: text(i.code),
      severity: oneOf<LineIssue['severity']>(i.severity, SEVERITIES),
    };
  });
  const blocking = issues.some((i) => i.severity === 'BLOCKING');
  if (blocking !== (status === 'ERROR')) corrupt();
  return issues;
}

function rawPayload(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) corrupt();
  const cells = Object.entries(value);
  if (cells.some(([, cell]) => typeof cell !== 'string')) corrupt();
  return Object.fromEntries(cells) as Record<string, string>;
}

/** One stored line with its normalized values, raw cells, raw hash and issues (lineage). */
export function lineView(row: LineRow): CarrierStatementLine {
  const fees = Object.fromEntries(FEE_COLUMNS.map((f) => [f, vnd(row[f])])) as Record<
    (typeof FEE_COLUMNS)[number],
    number | null
  >;
  if (typeof row.raw_sha256 !== 'string' || !SHA256.test(row.raw_sha256)) corrupt();
  const weight = row.charged_weight_g;
  return {
    row_number: int(row.row_number, 1),
    status: oneOf(row.status, LINE_STATUSES),
    waybill: row.waybill,
    source_order_id: row.source_order_id,
    batch_ref: row.batch_ref,
    reported_on: row.reported_on ? iso(row.reported_on, 10) : null,
    cod_vnd: vnd(row.cod_vnd),
    ...fees,
    fee_total_vnd: vnd(row.fee_total_vnd),
    charged_weight_g: weight === null ? null : int(weight, 0),
    raw_sha256: row.raw_sha256,
    raw_payload: rawPayload(row.raw_payload),
    issues: storedIssues(row.status, row.issues),
  };
}

/**
 * An import in a list: every stored column except the tenant and the private storage path, each one
 * decoded on its own so a new column never leaks into the closed response schema.
 */
export function importSummary(row: ImportRow): CarrierStatementImportSummary {
  if (typeof row.file_sha256 !== 'string' || !SHA256.test(row.file_sha256)) corrupt();
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    revision: int(row.revision, 1),
    status: oneOf(row.status, IMPORT_STATUSES),
    file_name: text(row.file_name),
    file_size_bytes: int(row.file_size_bytes, 1),
    file_sha256: row.file_sha256,
    mapping_version: int(row.mapping_version, 1),
    normalization_version: int(row.normalization_version, 1),
    line_count: int(row.line_count, 1),
    error_line_count: int(row.error_line_count, 0),
    warning_line_count: int(row.warning_line_count, 0),
    batches: storedBatches(row.batches),
    created_by: row.created_by,
    created_at: iso(row.created_at),
  };
}
