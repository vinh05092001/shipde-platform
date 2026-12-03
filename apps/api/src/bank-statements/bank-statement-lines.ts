import { createHash } from 'node:crypto';
import { parseCsv } from '../imports/imports.parser';

/** D3: template v1. Mapping and normalization versions are stored on every import (lineage). */
export const BANK_RULE_VERSIONS = { mapping_version: 1, normalization_version: 1 } as const;

const REQUIRED = ['transaction_id', 'posted_at', 'amount_vnd', 'direction'];
const OPTIONAL = ['transfer_reference', 'counterparty_name', 'description'];
const KNOWN = new Set([...REQUIRED, ...OPTIONAL]);
/** D6: free text that never leaves the private raw file. */
const NEVER_STORED = new Set(['description']);

const TXN_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
/** D5: whole VND, 1 to 12 digits, never a sign, separator or decimal point. */
const MONEY = /^[0-9]{1,12}$/;
/**
 * RFC 3339 with an explicit offset (D5): a time without one is never guessed. The fraction may
 * have any number of digits; RFC 3339 sets no precision limit.
 */
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export type Severity = 'BLOCKING' | 'WARNING';
export interface LineIssue {
  field: string;
  code: string;
  severity: Severity;
}
export interface BankLine {
  row_number: number;
  status: 'VALID' | 'WARNING' | 'ERROR';
  raw_payload: Record<string, string>;
  raw_sha256: string;
  transaction_id: string | null;
  posted_at: string | null;
  amount_vnd: number | null;
  direction: 'CREDIT' | 'DEBIT' | null;
  transfer_reference: string | null;
  counterparty_name_masked: string | null;
  /** SHA-256 of the canonical transaction (id, instant, amount, direction, reference); D7. */
  canonical_sha256: string | null;
  duplicate: boolean;
  issues: LineIssue[];
}

/** A file that cannot be read as template v1 at all: rejected with 400 and nothing stored. */
export class BankFileError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A real calendar instant with a valid offset, as ISO 8601 UTC; otherwise null. */
export function readInstant(value: string): string | null {
  const m = INSTANT.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  // setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999, so `0099` would fail.
  const day = new Date(0);
  day.setUTCFullYear(y, mo - 1, d);
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) {
    return null;
  }
  if (h > 23 || mi > 59 || s > 59) return null;
  // D5: the offset is at most 14 hours, so +14:00 is the last valid value.
  if (m[9] && Number(m[11]) > 59) return null;
  if (m[9] && Number(m[10]) * 60 + Number(m[11]) > 14 * 60) return null;
  // The exact instant in UTC: whole seconds from the offset, then the fraction as written
  // (trailing zeros dropped, at least 3 digits), so sub-millisecond digits are never rounded.
  const sign = m[9] === '-' ? -1 : 1;
  const offsetMinutes = m[9] ? sign * (Number(m[10]) * 60 + Number(m[11])) : 0;
  day.setUTCHours(h, mi, s, 0);
  const utc = new Date(day.getTime() - offsetMinutes * 60_000);
  if (utc.getUTCFullYear() < 1 || utc.getUTCFullYear() > 9999) return null;
  // A linear scan, not /0+$/: that regex rescans a long inner run of zeros quadratically.
  const digits = (m[7] ?? '').slice(1);
  let end = digits.length;
  while (end > 0 && digits[end - 1] === '0') end--;
  const fraction = digits.slice(0, end).padEnd(3, '0');
  return `${utc.toISOString().slice(0, 19)}.${fraction}Z`;
}

/** D6: the first code point of each word, then `***`; nothing else of the name is kept. */
export function maskName(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `${[...word][0]}***`)
    .join(' ');
}

function readLine(row: Record<string, string>, headers: string[], rowNumber: number): BankLine {
  const cell: Record<string, string> = {};
  for (const h of headers) cell[h.toLowerCase()] = (row[h] ?? '').trim();
  const issues: LineIssue[] = [];
  const add = (field: string, code: string, severity: Severity = 'BLOCKING') =>
    issues.push({ field, code, severity });
  if (Object.keys(row).some((k) => k.startsWith('__extra_'))) add('row_structure', 'EXTRA_COLUMNS');
  const raw: Record<string, string> = {};
  for (const h of headers) raw[h.toLowerCase()] = row[h] ?? '';
  const need = (field: string, code: string, ok: (v: string) => boolean): string | null => {
    const value = cell[field];
    // A control character anywhere in the cell as written is refused, even where trim() removes it.
    if (value && ok(value) && !CONTROL.test(raw[field] ?? '')) return value;
    add(field, value ? code : 'REQUIRED');
    return null;
  };
  const transaction_id = need('transaction_id', 'INVALID_FORMAT', (v) => TXN_ID.test(v));
  const posted = need('posted_at', 'INVALID_DATE', (v) => readInstant(v) !== null);
  const posted_at = posted ? readInstant(posted) : null;
  const amount = need('amount_vnd', 'INVALID_AMOUNT', (v) => MONEY.test(v) && Number(v) >= 1);
  const amount_vnd = amount === null ? null : Number(amount);
  const dir = need('direction', 'INVALID_VALUE', (v) => /^(credit|debit)$/i.test(v));
  const direction = dir ? (dir.toUpperCase() as 'CREDIT' | 'DEBIT') : null;
  // BR-BNK-01: the reference is kept exactly as written, surrounding spaces included.
  const referenceHeader = headers.find((h) => h.toLowerCase() === 'transfer_reference');
  const reference = referenceHeader ? (row[referenceHeader] ?? '') : '';
  const badReference = [...reference].length > 140 || CONTROL.test(reference);
  if (badReference) add('transfer_reference', 'INVALID_FORMAT');
  const transfer_reference = reference && !badReference ? reference : null;
  // D6: only an inbound counterparty is kept, masked; an outbound one is dropped.
  // The control check reads the cell as written: trimming first would hide a tab at either end.
  const nameHeader = headers.find((h) => h.toLowerCase() === 'counterparty_name');
  const rawName = nameHeader ? (row[nameHeader] ?? '') : '';
  const name = rawName.trim();
  const badName = [...name].length > 255 || CONTROL.test(rawName);
  if (rawName && badName) add('counterparty_name', 'INVALID_FORMAT', 'WARNING');
  const masked = name && !badName && direction === 'CREDIT' ? maskName(name) : null;
  const raw_payload: Record<string, string> = {};
  for (const h of headers) {
    const key = h.toLowerCase();
    if (NEVER_STORED.has(key)) continue;
    raw_payload[key] = key === 'counterparty_name' ? (masked ?? '') : (row[h] ?? '');
  }
  // A rejected reference would hash as null: such a line never enters dedupe.
  const complete = transaction_id && posted_at && amount_vnd !== null && direction && !badReference;
  return {
    row_number: rowNumber,
    status: 'VALID',
    raw_payload,
    raw_sha256: sha256(JSON.stringify(raw_payload)),
    transaction_id,
    posted_at,
    amount_vnd,
    direction,
    transfer_reference,
    counterparty_name_masked: masked,
    canonical_sha256: complete
      ? sha256(
          JSON.stringify([transaction_id, posted_at, amount_vnd, direction, transfer_reference])
        )
      : null,
    duplicate: false,
    issues,
  };
}

/**
 * Parses template v1 and validates every line (pure). Dedupe (D7) runs once, in
 * `settleBankStatement`, against earlier imports and earlier lines of the file together.
 */
export function readBankStatement(text: string): BankLine[] {
  let parsed: ReturnType<typeof parseCsv>;
  try {
    // Cells exactly as written (the reference is compared byte for byte) and an empty surplus
    // cell kept, so a row with extra cells is EXTRA_COLUMNS even when they are empty (D5).
    parsed = parseCsv(text, { keepCellWhitespace: true, keepEmptySurplus: true });
  } catch {
    throw new BankFileError('FILE_PARSE_ERROR');
  }
  const keys = parsed.headers.map((h) => h.toLowerCase());
  // An unknown column may hold data the template cannot classify for privacy: never guess.
  if (keys.some((k) => !KNOWN.has(k)) || new Set(keys).size !== keys.length) {
    throw new BankFileError('UNKNOWN_COLUMN');
  }
  if (REQUIRED.some((k) => !keys.includes(k))) throw new BankFileError('MISSING_COLUMN');
  if (!parsed.rows.length) throw new BankFileError('EMPTY_FILE');
  return parsed.rows.map((row, i) => readLine(row, parsed.headers, parsed.rowNumbers[i]));
}

function markRepeat(line: BankLine, known: Set<string>) {
  if (known.has(line.canonical_sha256!)) {
    line.duplicate = true;
    line.issues.push({
      field: 'transaction_id',
      code: 'DUPLICATE_TRANSACTION',
      severity: 'WARNING',
    });
  } else {
    line.issues.push({
      field: 'transaction_id',
      code: 'CONFLICTING_TRANSACTION',
      severity: 'BLOCKING',
    });
  }
}

/**
 * D7: one dedupe pass over the file, seeded with the transactions already staged by earlier
 * imports of the shop (transaction id → canonical hashes). A line whose content is already known
 * is a DUPLICATE_TRANSACTION warning; other content is a blocking CONFLICTING_TRANSACTION. A
 * conflicting copy never becomes known, so it never vouches for a later line. Then sets each line status and the import status. No silent partial import: one ERROR line
 * blocks the whole file, and every line is kept.
 */
export function settleBankStatement(lines: BankLine[], earlier: Map<string, Set<string>>) {
  const known = new Map(earlier);
  for (const line of lines) {
    if (!line.transaction_id || !line.canonical_sha256) continue;
    const hashes = known.get(line.transaction_id);
    if (!hashes) known.set(line.transaction_id, new Set([line.canonical_sha256]));
    else markRepeat(line, hashes);
  }
  for (const l of lines) {
    const blocking = l.issues.some((x) => x.severity === 'BLOCKING');
    l.status = blocking ? 'ERROR' : l.issues.length ? 'WARNING' : 'VALID';
    // An ERROR line is never a usable transaction, so it is not counted as a duplicate either.
    if (blocking) l.duplicate = false;
  }
  const count = (f: (l: BankLine) => boolean) => lines.filter(f).length;
  const error_line_count = count((l) => l.status === 'ERROR');
  return {
    status: error_line_count ? ('BLOCKED' as const) : ('STAGED' as const),
    line_count: lines.length,
    error_line_count,
    warning_line_count: count((l) => l.status === 'WARNING'),
    duplicate_line_count: count((l) => l.duplicate),
    candidate_line_count: count(
      (l) => l.status !== 'ERROR' && !l.duplicate && l.direction === 'CREDIT'
    ),
  };
}
