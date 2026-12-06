import type { CarrierStatementValidationIssueLine } from '@shipde/contracts';
import { isObject, isUuid } from '../claim-policies/claim-policies-api';

type Json = Record<string, unknown>;
type LineIssue = CarrierStatementValidationIssueLine['issues'][number];

/** FEAT-IMP-02 A2/B2 (D8, D18): closed severities, fields, codes and writer pairs. */
export const VALIDATION_ISSUE_SEVERITIES = ['BLOCKING', 'WARNING'] as const;
export type ValidationIssueSeverity = (typeof VALIDATION_ISSUE_SEVERITIES)[number];

const FEE_FIELDS = [
  'fee_base_vnd',
  'fee_surcharge_vnd',
  'fee_cod_vnd',
  'fee_insurance_vnd',
  'fee_return_vnd',
  'fee_vat_vnd',
] as const;

const DECLARED_FIELDS = ['batch_total_cod_vnd', 'batch_total_fee_vnd'] as const;
const AMOUNT_FIELDS = ['cod_vnd', ...FEE_FIELDS, ...DECLARED_FIELDS] as const;

export const VALIDATION_ISSUE_FIELDS = [
  'row_structure',
  'waybill',
  'source_order_id',
  'batch_ref',
  'reported_on',
  'cod_vnd',
  'fee_base_vnd',
  'fee_surcharge_vnd',
  'fee_cod_vnd',
  'fee_insurance_vnd',
  'fee_return_vnd',
  'fee_vat_vnd',
  'charged_weight_g',
  'batch_total_cod_vnd',
  'batch_total_fee_vnd',
] as const;
export type ValidationIssueField = (typeof VALIDATION_ISSUE_FIELDS)[number];

export const VALIDATION_ISSUE_CODES = [
  'REQUIRED',
  'INVALID_FORMAT',
  'INVALID_DATE',
  'INVALID_AMOUNT',
  'INVALID_WEIGHT',
  'EXTRA_COLUMNS',
  'BATCH_TOTAL_INCONSISTENT',
  'DATA_INCOMPLETE',
  'DUPLICATE_WAYBILL',
] as const;
export type ValidationIssueCode = (typeof VALIDATION_ISSUE_CODES)[number];

/** Exact (code, field, severity) table from FEAT-IMP-02 D6/D11 (`statement-validation-stored.ts`). */
export const VALIDATION_ISSUE_PAIRS: Record<
  ValidationIssueCode,
  { severity: ValidationIssueSeverity; fields: readonly ValidationIssueField[] }
> = {
  REQUIRED: {
    severity: 'BLOCKING',
    fields: ['waybill', 'batch_ref', 'reported_on', ...AMOUNT_FIELDS],
  },
  INVALID_FORMAT: {
    severity: 'BLOCKING',
    fields: ['waybill', 'batch_ref', 'source_order_id'],
  },
  INVALID_DATE: {
    severity: 'BLOCKING',
    fields: ['reported_on'],
  },
  INVALID_AMOUNT: {
    severity: 'BLOCKING',
    fields: [...AMOUNT_FIELDS],
  },
  INVALID_WEIGHT: {
    severity: 'BLOCKING',
    fields: ['charged_weight_g'],
  },
  EXTRA_COLUMNS: {
    severity: 'BLOCKING',
    fields: ['row_structure'],
  },
  BATCH_TOTAL_INCONSISTENT: {
    severity: 'BLOCKING',
    fields: [...DECLARED_FIELDS],
  },
  DATA_INCOMPLETE: {
    severity: 'WARNING',
    fields: ['charged_weight_g'],
  },
  DUPLICATE_WAYBILL: {
    severity: 'WARNING',
    fields: ['waybill'],
  },
};

export interface ValidationIssueFilter {
  readonly severity: ValidationIssueSeverity | null;
  readonly field: ValidationIssueField | null;
  readonly code: ValidationIssueCode | null;
}

export const EMPTY_ISSUE_FILTER: ValidationIssueFilter = Object.freeze({
  severity: null,
  field: null,
  code: null,
});

export const isIssueFilterEmpty = (filter: ValidationIssueFilter): boolean =>
  filter.severity === null && filter.field === null && filter.code === null;

export interface ValidationIssuesPage {
  readonly import_id: string;
  readonly items: CarrierStatementValidationIssueLine[];
  readonly next_cursor: string | null;
}

export interface DecodeValidationIssuesExpectation {
  readonly importId: string;
  readonly filter: ValidationIssueFilter;
  readonly limit: number;
  readonly afterRow?: number;
}

/** OpenAPI `cursor` schema: opaque token `^[A-Za-z0-9_-]{1,512}$`. */
export const VALIDATION_CURSOR_RE = /^[A-Za-z0-9_-]{1,512}$/;
const MAX_ROW = 2 ** 31 - 1;
const PAGE_KEYS = ['import_id', 'items', 'next_cursor'] as const;
const LINE_KEYS = ['row_number', 'status', 'issues'] as const;
const ISSUE_KEYS = ['field', 'code', 'severity'] as const;

const closed = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

const isRowNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= MAX_ROW;

export const isValidationSeverity = (v: unknown): v is ValidationIssueSeverity =>
  typeof v === 'string' && (VALIDATION_ISSUE_SEVERITIES as readonly string[]).includes(v);

export const isValidationField = (v: unknown): v is ValidationIssueField =>
  typeof v === 'string' && (VALIDATION_ISSUE_FIELDS as readonly string[]).includes(v);

export const isValidationCode = (v: unknown): v is ValidationIssueCode =>
  typeof v === 'string' && (VALIDATION_ISSUE_CODES as readonly string[]).includes(v);

function isClosedLineIssue(v: unknown): v is LineIssue {
  if (!isObject(v) || !closed(v, ISSUE_KEYS)) return false;
  if (
    !isValidationCode(v.code) ||
    !isValidationField(v.field) ||
    !isValidationSeverity(v.severity)
  ) {
    return false;
  }
  const pair = VALIDATION_ISSUE_PAIRS[v.code];
  return pair.severity === v.severity && pair.fields.includes(v.field);
}

function matchesFilter(issue: LineIssue, filter: ValidationIssueFilter): boolean {
  return (
    (filter.severity === null || issue.severity === filter.severity) &&
    (filter.field === null || issue.field === filter.field) &&
    (filter.code === null || issue.code === filter.code)
  );
}

function decodeIssueLine(
  v: unknown,
  filter: ValidationIssueFilter
): CarrierStatementValidationIssueLine | null {
  if (!isObject(v) || !closed(v, LINE_KEYS)) return null;
  if (!isRowNumber(v.row_number)) return null;
  if (v.status !== 'WARNING' && v.status !== 'ERROR') return null;
  if (!Array.isArray(v.issues) || v.issues.length === 0) return null;

  const seen = new Set<string>();
  let hasBlocking = false;
  for (const raw of v.issues) {
    if (!isClosedLineIssue(raw)) return null;
    if (!matchesFilter(raw, filter)) return null;
    const key = `${raw.field}\u0000${raw.code}`;
    if (seen.has(key)) return null;
    seen.add(key);
    if (raw.severity === 'BLOCKING') hasBlocking = true;
  }

  // A WARNING line can never carry a BLOCKING issue; when unfiltered, an ERROR line must carry one.
  if (v.status === 'WARNING' && hasBlocking) return null;
  if (v.status === 'ERROR' && isIssueFilterEmpty(filter) && !hasBlocking) return null;

  return v as unknown as CarrierStatementValidationIssueLine;
}

/**
 * FEAT-IMP-02 Slice B2 (D19): strict closed decoder for `GET .../validation/issues`.
 * Rejects extra keys (preventing any leaked waybill/amount/payer value), mismatched `import_id`,
 * out-of-order rows, invalid `(code, field, severity)` pairs, filter mismatches, and incoherent
 * pagination (`next_cursor` on empty page or items exceeding `limit`).
 */
export function decodeValidationIssues(
  body: unknown,
  expected: DecodeValidationIssuesExpectation
): ValidationIssuesPage | null {
  if (!isObject(body) || !closed(body, ['data', 'meta']) || !isObject(body.meta)) return null;
  const data = body.data;
  if (!isObject(data) || !closed(data, PAGE_KEYS)) return null;
  if (!isUuid(data.import_id) || data.import_id !== expected.importId) return null;
  if (
    data.next_cursor !== null &&
    (typeof data.next_cursor !== 'string' || !VALIDATION_CURSOR_RE.test(data.next_cursor))
  ) {
    return null;
  }
  if (!Array.isArray(data.items) || data.items.length > expected.limit) return null;
  if (data.items.length === 0 && data.next_cursor !== null) return null;

  const items: CarrierStatementValidationIssueLine[] = [];
  let prevRow = expected.afterRow ?? 0;
  for (const raw of data.items) {
    const line = decodeIssueLine(raw, expected.filter);
    if (!line || line.row_number <= prevRow) return null;
    prevRow = line.row_number;
    items.push(line);
  }

  return {
    import_id: data.import_id,
    items,
    next_cursor: data.next_cursor,
  };
}
