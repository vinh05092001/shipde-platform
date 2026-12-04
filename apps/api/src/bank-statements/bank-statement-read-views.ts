import type {
  BankStatementImport as ImportRow,
  BankStatementImportLine as LineRow,
} from '@prisma/client';
import type {
  BankStatementImport,
  BankStatementImportSummary,
  BankStatementLine,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** The line columns a read selects: never the tenant, the line id or the import id. */
export const LINE_SELECT = {
  row_number: true,
  status: true,
  transaction_id: true,
  posted_at: true,
  amount_vnd: true,
  direction: true,
  transfer_reference: true,
  counterparty_name_masked: true,
  is_duplicate: true,
  raw_sha256: true,
  canonical_sha256: true,
  raw_payload: true,
  issues: true,
} as const;
export type StoredLine = Pick<LineRow, keyof typeof LINE_SELECT>;

const IMPORT_STATUSES = new Set(['STAGED', 'BLOCKED']);
const LINE_STATUSES = new Set(['VALID', 'WARNING', 'ERROR']);
const DIRECTIONS = new Set(['CREDIT', 'DEBIT']);
const SEVERITIES = new Set(['BLOCKING', 'WARNING']);
const SHA256 = /^[0-9a-f]{64}$/;
/** A1 D5: whole VND, 1 to 12 digits. */
const MAX_AMOUNT = 999_999_999_999n;

/** D16: stored data that breaks the A1 invariants is never shown; a non-retryable 500 instead. */
export function corrupt(): never {
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu sao kê không hợp lệ', false);
}

function count(value: number, min: number): number {
  if (!Number.isSafeInteger(value) || value < min) corrupt();
  return value;
}

/** An instant inside years 0001..9999 (the A1 range), as RFC 3339 UTC with milliseconds. */
function instant(value: Date): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) corrupt();
  const year = value.getUTCFullYear();
  if (year < 1 || year > 9999) corrupt();
  return value.toISOString();
}

/** D16: the stored facts of an import, each field picked by name (closed response schema). */
export function importSummary(row: ImportRow): BankStatementImportSummary {
  const lines = count(row.line_count, 1);
  const errors = count(row.error_line_count, 0);
  const warnings = count(row.warning_line_count, 0);
  const duplicates = count(row.duplicate_line_count, 0);
  const candidates = count(row.candidate_line_count, 0);
  if (!IMPORT_STATUSES.has(row.status) || !SHA256.test(row.file_sha256)) corrupt();
  if (errors + warnings > lines || duplicates > warnings || candidates > lines - errors) corrupt();
  // A1 D9: BLOCKED exactly when an error line exists.
  if ((row.status === 'BLOCKED') !== errors > 0) corrupt();
  return {
    id: row.id,
    revision: count(row.revision, 1),
    status: row.status as BankStatementImportSummary['status'],
    file_name: row.file_name,
    file_size_bytes: count(row.file_size_bytes, 1),
    file_sha256: row.file_sha256,
    mapping_version: count(row.mapping_version, 1),
    normalization_version: count(row.normalization_version, 1),
    line_count: lines,
    error_line_count: errors,
    warning_line_count: warnings,
    duplicate_line_count: duplicates,
    candidate_line_count: candidates,
    created_by: row.created_by,
    created_at: instant(row.created_at),
  };
}

/** The issues the upload answered with: each one a field, a code and a known severity only. */
export function checkedIssues(issues: BankStatementImport['issues']) {
  for (const i of issues) {
    if (typeof i.field !== 'string' || typeof i.code !== 'string') corrupt();
    if (!SEVERITIES.has(i.severity)) corrupt();
  }
  return issues;
}

/** Stored issues: none on a VALID line, at least one with exactly field, code, severity otherwise. */
function lineIssues(status: string, issues: unknown): BankStatementLine['issues'] {
  if (status === 'VALID') {
    if (issues !== null) corrupt();
    return [];
  }
  if (!Array.isArray(issues) || !issues.length) corrupt();
  return issues.map((i: unknown) => {
    if (!i || typeof i !== 'object' || Array.isArray(i)) corrupt();
    const { field, code, severity, ...rest } = i as Record<string, unknown>;
    if (Object.keys(rest).length || typeof field !== 'string' || typeof code !== 'string') {
      corrupt();
    }
    if (typeof severity !== 'string' || !SEVERITIES.has(severity)) corrupt();
    return { field, code, severity: severity as 'BLOCKING' | 'WARNING' };
  });
}

/** A1 D6: the redacted template cells, every value a string. */
function payload(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) corrupt();
  const out: Record<string, string> = {};
  for (const [key, cell] of Object.entries(value)) {
    if (typeof cell !== 'string') corrupt();
    out[key] = cell;
  }
  return out;
}

/** D16: one stored line with masked fields only; amounts as integer VND, never rounded. */
export function lineView(row: StoredLine): BankStatementLine {
  if (!LINE_STATUSES.has(row.status) || !SHA256.test(row.raw_sha256)) corrupt();
  if (row.canonical_sha256 !== null && !SHA256.test(row.canonical_sha256)) corrupt();
  if (row.direction !== null && !DIRECTIONS.has(row.direction)) corrupt();
  const amount = row.amount_vnd;
  if (amount !== null && (amount < 1n || amount > MAX_AMOUNT)) corrupt();
  // A1 D9: every non-ERROR line is a complete canonical transaction.
  const complete =
    row.transaction_id !== null &&
    row.posted_at !== null &&
    amount !== null &&
    row.direction !== null &&
    row.canonical_sha256 !== null;
  if (row.status !== 'ERROR' && !complete) corrupt();
  if (row.counterparty_name_masked !== null && row.direction !== 'CREDIT') corrupt();
  if (row.is_duplicate && row.status !== 'WARNING') corrupt();
  return {
    row_number: count(row.row_number, 1),
    status: row.status as BankStatementLine['status'],
    transaction_id: row.transaction_id,
    posted_at: row.posted_at === null ? null : instant(row.posted_at),
    amount_vnd: amount === null ? null : Number(amount),
    direction: row.direction as BankStatementLine['direction'],
    transfer_reference: row.transfer_reference,
    counterparty_name_masked: row.counterparty_name_masked,
    is_duplicate: row.is_duplicate,
    raw_sha256: row.raw_sha256,
    canonical_sha256: row.canonical_sha256,
    raw_payload: payload(row.raw_payload),
    issues: lineIssues(row.status, row.issues),
  };
}
