import { createHash } from 'node:crypto';
import { parseCsv } from '../imports/imports.parser';

/** D3: template v1. Mapping and normalization versions are stored on every import (lineage). */
export const STATEMENT_RULE_VERSIONS = { mapping_version: 1, normalization_version: 1 } as const;

/** One column per FeeComponentCategory (BASE, SURCHARGE, COD, INSURANCE, RETURN, VAT). */
export const FEE_COLUMNS = [
  'fee_base_vnd',
  'fee_surcharge_vnd',
  'fee_cod_vnd',
  'fee_insurance_vnd',
  'fee_return_vnd',
  'fee_vat_vnd',
] as const;
const DECLARED = ['batch_total_cod_vnd', 'batch_total_fee_vnd'] as const;
const REQUIRED = [
  'waybill',
  'batch_ref',
  'reported_on',
  'charged_weight_g',
  'cod_vnd',
  ...FEE_COLUMNS,
  ...DECLARED,
];
const KNOWN = new Set([...REQUIRED, 'source_order_id']);

/** D4: whole VND without sign, separator or decimals; 10 digits keep every 50 000-line sum exact. */
const MONEY = /^[0-9]{1,10}$/;
/** Declared batch totals are sums of line amounts: any whole VND that is still a safe integer. */
const TOTAL = /^[0-9]{1,16}$/;
const WEIGHT = /^[0-9]{1,7}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface LineIssue {
  field: string;
  code: string;
  severity: 'BLOCKING' | 'WARNING';
}
export type FeeColumn = (typeof FEE_COLUMNS)[number];
export interface StatementLine {
  row_number: number;
  status: 'VALID' | 'WARNING' | 'ERROR';
  raw_payload: Record<string, string>;
  raw_sha256: string;
  waybill: string | null;
  source_order_id: string | null;
  batch_ref: string | null;
  reported_on: string | null;
  cod_vnd: number | null;
  fees: Record<FeeColumn, number | null>;
  fee_total_vnd: number | null;
  charged_weight_g: number | null;
  issues: LineIssue[];
}
export interface BatchTotals {
  batch_ref: string;
  line_count: number;
  cod_total_vnd: number;
  fee_total_vnd: number;
  declared_cod_total_vnd: number | null;
  declared_fee_total_vnd: number | null;
  control_status: 'MATCHED' | 'MISMATCH' | 'UNVERIFIABLE';
}

/** A file that cannot be read as template v1 at all: rejected with 400 and nothing stored (D5). */
export class StatementFileError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function realDate(value: string): string | null {
  const m = DATE.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.toISOString().slice(0, 10) === value ? value : null;
}

function readLine(row: Record<string, string>, headers: string[], rowNumber: number) {
  const raw: Record<string, string> = {};
  const cell: Record<string, string> = {};
  for (const h of headers) {
    raw[h] = row[h] ?? '';
    cell[h.toLowerCase()] = raw[h].trim();
  }
  // Cells beyond the header (`__extra_<n>` from the shared parser) stay in the raw payload.
  const extra = Object.keys(row).filter((k) => k.startsWith('__extra_'));
  for (const k of extra) raw[k] = row[k];
  const issues: LineIssue[] = [];
  const block = (field: string, code: string) => issues.push({ field, code, severity: 'BLOCKING' });
  const read = (field: string, re: RegExp, code: string): string | null => {
    const value = cell[field];
    if (value && re.test(value)) return value;
    block(field, value ? code : 'REQUIRED');
    return null;
  };
  const money = (field: string, re = MONEY) => {
    const v = read(field, re, 'INVALID_AMOUNT');
    if (v === null) return null;
    if (Number.isSafeInteger(Number(v))) return Number(v);
    block(field, 'INVALID_AMOUNT');
    return null;
  };
  if (extra.length) block('row_structure', 'EXTRA_COLUMNS');
  const waybill = read('waybill', CODE, 'INVALID_FORMAT')?.toUpperCase() ?? null;
  const batch_ref = read('batch_ref', CODE, 'INVALID_FORMAT');
  const date = read('reported_on', DATE, 'INVALID_DATE');
  const reported_on = date && realDate(date);
  if (date && !reported_on) block('reported_on', 'INVALID_DATE');
  const cod_vnd = money('cod_vnd');
  const fees = Object.fromEntries(FEE_COLUMNS.map((f) => [f, money(f)])) as StatementLine['fees'];
  const parts = Object.values(fees);
  const fee_total_vnd = parts.includes(null) ? null : (parts as number[]).reduce((s, p) => s + p);
  const declared = DECLARED.map((f) => money(f, TOTAL));
  // BR-AUD-02: a missing weight only makes the weight checks data-incomplete.
  const weight = cell.charged_weight_g ? read('charged_weight_g', WEIGHT, 'INVALID_WEIGHT') : null;
  if (!cell.charged_weight_g) {
    issues.push({ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' });
  }
  const order = cell.source_order_id ?? '';
  const badOrder = [...order].length > 128 || CONTROL.test(order);
  if (badOrder) block('source_order_id', 'INVALID_FORMAT');
  const line: StatementLine = {
    row_number: rowNumber,
    status: 'VALID',
    raw_payload: raw,
    raw_sha256: createHash('sha256').update(JSON.stringify(raw)).digest('hex'),
    waybill,
    source_order_id: badOrder || !order ? null : order,
    batch_ref,
    reported_on,
    cod_vnd,
    fees,
    fee_total_vnd,
    charged_weight_g: weight === null ? null : Number(weight),
    issues,
  };
  return { line, declared };
}

/**
 * Parses and validates a template v1 statement (pure). D6: per batch, the line sums must equal the
 * batch totals the carrier declared, identically, on every line of that batch. No silent partial
 * import: one blocking line or one batch that is not MATCHED blocks the whole file.
 */
export function validateStatement(text: string) {
  let parsed: ReturnType<typeof parseCsv>;
  try {
    parsed = parseCsv(text);
  } catch {
    throw new StatementFileError('FILE_PARSE_ERROR');
  }
  const keys = parsed.headers.map((h) => h.toLowerCase());
  // An unknown column could be a fee component the template does not know: never drop it silently.
  if (keys.some((k) => !KNOWN.has(k)) || new Set(keys).size !== keys.length) {
    throw new StatementFileError('UNKNOWN_COLUMN');
  }
  if (REQUIRED.some((k) => !keys.includes(k))) throw new StatementFileError('MISSING_COLUMN');
  if (!parsed.rows.length) throw new StatementFileError('EMPTY_FILE');
  const batches = new Map<string, BatchTotals>();
  const seen = new Set<string>();
  const lines = parsed.rows.map((row, i) => {
    const { line, declared } = readLine(row, parsed.headers, parsed.rowNumbers[i]);
    if (!line.batch_ref) return line;
    const [cod, fee] = declared;
    let batch = batches.get(line.batch_ref);
    if (!batch) {
      batch = {
        batch_ref: line.batch_ref,
        line_count: 0,
        cod_total_vnd: 0,
        fee_total_vnd: 0,
        declared_cod_total_vnd: cod,
        declared_fee_total_vnd: fee,
        control_status: 'MATCHED',
      };
      batches.set(line.batch_ref, batch);
    } else {
      // Each declared column is compared on its own so the issue names the column that differs.
      const firstDeclared = [batch.declared_cod_total_vnd, batch.declared_fee_total_vnd];
      [cod, fee].forEach((value, i) => {
        if (value === firstDeclared[i]) return;
        line.issues.push({
          field: DECLARED[i],
          code: 'BATCH_TOTAL_INCONSISTENT',
          severity: 'BLOCKING',
        });
      });
    }
    batch.line_count += 1;
    batch.cod_total_vnd += line.cod_vnd ?? 0;
    batch.fee_total_vnd += line.fee_total_vnd ?? 0;
    // A repeated waybill can be the carrier's duplicate deduction: kept as evidence, flagged only.
    const key = `${line.batch_ref}\u0000${line.waybill}`;
    if (line.waybill && seen.has(key)) {
      line.issues.push({ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' });
    }
    seen.add(key);
    if (line.issues.some((x) => x.severity === 'BLOCKING')) batch.control_status = 'UNVERIFIABLE';
    return line;
  });
  for (const b of batches.values()) {
    if (!Number.isSafeInteger(b.cod_total_vnd) || !Number.isSafeInteger(b.fee_total_vnd)) {
      throw new Error('statement total out of range');
    }
    const matched =
      b.cod_total_vnd === b.declared_cod_total_vnd && b.fee_total_vnd === b.declared_fee_total_vnd;
    if (b.control_status === 'MATCHED' && !matched) b.control_status = 'MISMATCH';
  }
  for (const l of lines) {
    const blocking = l.issues.some((x) => x.severity === 'BLOCKING');
    l.status = blocking ? 'ERROR' : l.issues.length ? 'WARNING' : 'VALID';
  }
  const all = [...batches.values()];
  const clean =
    lines.every((l) => l.status !== 'ERROR') && all.every((b) => b.control_status === 'MATCHED');
  return { status: clean ? ('STAGED' as const) : ('BLOCKED' as const), lines, batches: all };
}
