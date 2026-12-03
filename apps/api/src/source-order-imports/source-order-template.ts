import { CarrierCode, normalizeCarrierCode } from '@shipde/contracts';

/**
 * FEAT-IMP-03 template v1: the canonical source-order columns of DATA-LIFECYCLE-IMPORTS "Required
 * source-order fields" that a shop's export can carry before a shipment exists in Ship Dễ (D3).
 * Every checker returns the canonical value, or null for a cell that is not valid.
 */
export const TEMPLATE_VERSION = 1 as const;

export type Severity = 'ERROR' | 'WARNING';
export type Cells = Partial<Record<ColumnKey, string>>;

const ORDER_ID = /^[\x21-\x7e]{1,128}$/;
const WAYBILL = /^[A-Za-z0-9._-]{1,64}$/;
const VND = /^(?:0|[1-9]\d{0,9})$/;
const GRAMS = /^[1-9]\d{0,6}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// RFC 3339 date-time: any number of fractional digits, `T` and `Z` in either letter case.
const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

/** Shipment states a source system can report once a shipment exists (STATE-MACHINES "Shipment"). */
export const DELIVERY_STATUSES = new Set([
  'CREATED',
  'READY_TO_PICK',
  'PICKED',
  'IN_TRANSIT',
  'DELIVERY_FAILED',
  'DELIVERED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
]);
const FEE_PAYERS = new Set(['SHOP', 'RECIPIENT', 'OTHER']);

/**
 * A real calendar date: the parts must survive a UTC round trip (rejects 2026-02-30). The year is set
 * with setUTCFullYear, because Date.UTC maps years 0-99 to 1900-1999.
 */
function calendarDate(value: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d);
  return at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d;
}

function carrier(value: string): string | null {
  const code = normalizeCarrierCode(value.toUpperCase());
  // The alias map is a plain object: membership is checked, never trusted from the lookup alone.
  return typeof code === 'string' && Object.hasOwn(CarrierCode, code) ? code : null;
}

const match = (re: RegExp) => (value: string) => (re.test(value) ? value : null);
const member = (set: Set<string>) => (value: string) =>
  set.has(value.toUpperCase()) ? value.toUpperCase() : null;

export const COLUMNS = {
  source_order_id: { required: true, check: match(ORDER_ID) },
  expected_cod_vnd: { required: true, check: match(VND) },
  carrier_code: { required: false, check: carrier },
  waybill: { required: false, check: match(WAYBILL) },
  delivery_status: { required: false, check: member(DELIVERY_STATUSES) },
  status_as_of: {
    required: false,
    check: (v: string) => {
      const m = DATE_TIME.exec(v);
      return m && calendarDate(m[1]) ? v : null;
    },
  },
  created_on: { required: false, check: (v: string) => (calendarDate(v) ? v : null) },
  delivered_on: { required: false, check: (v: string) => (calendarDate(v) ? v : null) },
  declared_weight_g: { required: false, check: match(GRAMS) },
  declared_value_vnd: { required: false, check: match(VND) },
  fee_payer: { required: false, check: member(FEE_PAYERS) },
} as const;

export type ColumnKey = keyof typeof COLUMNS;
export const COLUMN_KEYS = Object.keys(COLUMNS) as ColumnKey[];
export const REQUIRED_COLUMNS = COLUMN_KEYS.filter((k) => COLUMNS[k].required);

/** Cells that only a row about an existing shipment carries. */
const SHIPMENT_EVIDENCE: ColumnKey[] = [
  'waybill',
  'delivery_status',
  'status_as_of',
  'delivered_on',
];

export interface CellIssue {
  field: ColumnKey;
  code: 'REQUIRED' | 'INVALID' | 'DATA_INCOMPLETE';
  severity: Severity;
}

/**
 * Checks one row's cells (D4). A required or dependent value that is absent, and any value that is
 * present but malformed, is an ERROR; a missing value that only weakens a later check is a WARNING
 * (BR-AUD-02). `invalid` lists the fields whose present cell failed its format.
 */
export function checkRow(cells: Cells) {
  const issues: CellIssue[] = [];
  const valid: Partial<Record<ColumnKey, string>> = {};
  const invalid = new Set<ColumnKey>();
  for (const key of COLUMN_KEYS) {
    const raw = cells[key] ?? '';
    if (raw === '') {
      if (COLUMNS[key].required) issues.push({ field: key, code: 'REQUIRED', severity: 'ERROR' });
      continue;
    }
    const value = COLUMNS[key].check(raw);
    if (value === null) {
      invalid.add(key);
      issues.push({ field: key, code: 'INVALID', severity: 'ERROR' });
    } else valid[key] = value;
  }
  const absent = (key: ColumnKey) => (cells[key] ?? '') === '';
  // A shipment exists once the row carries a waybill or any shipment state, time or delivery date;
  // it is then identified only by carrier and waybill together (DATA-LIFECYCLE-IMPORTS).
  const shipment = SHIPMENT_EVIDENCE.some((key) => !absent(key));
  if (shipment && absent('carrier_code'))
    issues.push({ field: 'carrier_code', code: 'REQUIRED', severity: 'ERROR' });
  if (shipment && absent('waybill'))
    issues.push({ field: 'waybill', code: 'REQUIRED', severity: 'ERROR' });
  // A status without its time cannot be compared with carrier tracking.
  if (!absent('delivery_status') && absent('status_as_of'))
    issues.push({ field: 'status_as_of', code: 'REQUIRED', severity: 'ERROR' });
  if (valid.delivery_status === 'DELIVERED' && absent('delivered_on'))
    issues.push({ field: 'delivered_on', code: 'DATA_INCOMPLETE', severity: 'WARNING' });
  return { issues, valid, invalid };
}
