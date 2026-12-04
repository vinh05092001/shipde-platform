import { CanonicalApiException } from '../auth/auth.service';
import { DuplicateHeaderMappingError } from '../imports/import-mapping';
import { parseCsv } from '../imports/imports.parser';
import {
  COLUMN_KEYS,
  REQUIRED_COLUMNS,
  TEMPLATE_VERSION,
  checkRow,
  type CellIssue,
  type Cells,
  type ColumnKey,
  type Severity,
} from './source-order-template';

/** Issues returned in the response; the counts always cover every row (D6). */
export const MAX_LISTED_ISSUES = 200;

export interface ProfileIssue {
  row: number;
  field: ColumnKey | 'row';
  code: CellIssue['code'] | 'DUPLICATE' | 'EXTRA_CELLS';
  severity: Severity;
}

/** One data row as A2 stages it (D10): its template cells as written, valid values and issues. */
export interface AnalysedRow {
  row: number;
  raw: Record<string, string>;
  valid: Partial<Record<ColumnKey, string>>;
  issues: ProfileIssue[];
}

export interface FieldMetric {
  field: ColumnKey;
  column_present: boolean;
  filled: number;
  missing: number;
  invalid: number;
}

const FILE_MESSAGES = {
  INVALID_CSV: 'Không đọc được tệp CSV',
  DUPLICATE_COLUMN: 'Tệp có cột trùng tên',
  UNKNOWN_COLUMN: 'Tệp có cột không thuộc mẫu đơn nguồn',
  MISSING_COLUMN: 'Tệp thiếu cột bắt buộc',
  NO_ROWS: 'Tệp không có dòng dữ liệu',
} as const;

/** A file that is not template v1 is refused whole; no column name or cell value is echoed (D5). */
function fileError(code: keyof typeof FILE_MESSAGES): never {
  const message = FILE_MESSAGES[code];
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tệp đơn nguồn không hợp lệ',
    false,
    undefined,
    [{ field: 'content', code, message }]
  );
}

function readCsv(text: string) {
  try {
    // Strict quoting (D5): a quote that does not open a field is broken quoting, never trimmed away.
    // Only populated cells beyond the field limit count as surplus (D4 EXTRA_CELLS); blank
    // records count toward the 50 000-record limit (D5), as they do toward row numbers.
    return parseCsv(text, {
      strictQuotes: true,
      populatedOverflowOnly: true,
      countBlankRecords: true,
    });
  } catch (error) {
    // The shared reader compares header names in any letter case.
    if (error instanceof DuplicateHeaderMappingError) fileError('DUPLICATE_COLUMN');
    // Malformed quoting or more than 50 000 records.
    return null;
  }
}

/** Maps the header to template columns by exact name in any letter case; an unnamed column is unknown. */
function headerColumns(headers: string[]) {
  const known = new Map<string, ColumnKey>(COLUMN_KEYS.map((k) => [k, k]));
  const columns = new Map<string, ColumnKey>();
  const seen = new Set<ColumnKey>();
  for (const header of headers) {
    const key = known.get(header.toLowerCase());
    if (!key) fileError('UNKNOWN_COLUMN');
    seen.add(key);
    columns.set(header, key);
  }
  if (REQUIRED_COLUMNS.some((k) => !seen.has(k))) fileError('MISSING_COLUMN');
  return { columns, seen };
}

/**
 * Profiles a source-order CSV against template v1 without storing anything (D1): every row is
 * checked, a repeated source_order_id (valid or not) is an ERROR on each later row, and the result carries per-field
 * completeness, row counts, the expected COD total of valid cells and the first issues in row order.
 */
export function profileSourceOrders(text: string) {
  return analyseSourceOrders(text).profile;
}

/** The A1 profile together with every analysed row, for staging (D9, D10). */
export function analyseSourceOrders(text: string) {
  const parsed = readCsv(text);
  if (!parsed) fileError('INVALID_CSV');
  const { columns, seen } = headerColumns(parsed.headers);
  if (parsed.rows.length === 0) fileError('NO_ROWS');

  const metrics = new Map<ColumnKey, FieldMetric>(
    COLUMN_KEYS.map((field) => [
      field,
      { field, column_present: seen.has(field), filled: 0, missing: 0, invalid: 0 },
    ])
  );
  const firstRowOf = new Map<string, number>();
  const issues: ProfileIssue[] = [];
  const analysed: AnalysedRow[] = [];
  let issueCount = 0;
  let errorRows = 0;
  let warningRows = 0;
  let codTotal = 0;

  parsed.rows.forEach((record, index) => {
    const row = parsed.rowNumbers[index] ?? index + 1;
    const cells: Cells = {};
    const raw: Record<string, string> = {};
    let extra = false;
    for (const [name, value] of Object.entries(record)) {
      const key = columns.get(name);
      if (key) {
        cells[key] = value;
        raw[name] = value;
      } else if (value !== '') extra = true;
    }
    const { issues: found, valid, invalid } = checkRow(cells);
    const rowIssues: ProfileIssue[] = found.map((i) => ({ row, ...i }));
    if (extra) rowIssues.push({ row, field: 'row', code: 'EXTRA_CELLS', severity: 'ERROR' });
    // Every present id is compared as written, valid or not, so each later copy is reported.
    const id = cells.source_order_id ?? '';
    if (id !== '') {
      if (firstRowOf.has(id))
        rowIssues.push({ row, field: 'source_order_id', code: 'DUPLICATE', severity: 'ERROR' });
      else firstRowOf.set(id, row);
    }
    for (const metric of metrics.values()) {
      if ((cells[metric.field] ?? '') === '') metric.missing++;
      else metric.filled++;
      if (invalid.has(metric.field)) metric.invalid++;
    }
    if (valid.expected_cod_vnd !== undefined) codTotal += Number(valid.expected_cod_vnd);
    if (rowIssues.some((i) => i.severity === 'ERROR')) errorRows++;
    else if (rowIssues.length > 0) warningRows++;
    issueCount += rowIssues.length;
    for (const issue of rowIssues) if (issues.length < MAX_LISTED_ISSUES) issues.push(issue);
    analysed.push({ row, raw, valid, issues: rowIssues });
  });

  // 50 000 rows of at most 10 digits stay below 2^53; anything else is a defect, never a rounded total.
  if (!Number.isSafeInteger(codTotal)) throw new Error('Expected COD total is not a safe integer');
  const rowCount = parsed.rows.length;
  const profile = {
    template_version: TEMPLATE_VERSION,
    blocked: errorRows > 0,
    row_count: rowCount,
    valid_row_count: rowCount - errorRows - warningRows,
    warning_row_count: warningRows,
    error_row_count: errorRows,
    expected_cod_total_vnd: codTotal,
    fields: [...metrics.values()],
    issue_count: issueCount,
    issues,
    issues_truncated: issueCount > issues.length,
  };
  return { profile, rows: analysed };
}
