import { CanonicalApiException } from '../auth/auth.service';

/** The create body's closed key set (D3). */
export const THRESHOLD_FIELDS: ReadonlySet<string> = new Set([
  'carrier_account_id',
  'minimum_remittance_vnd',
  'source_reference',
  'effective_from',
]);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** D3: a whole VND amount up to one trillion, well inside Number.MAX_SAFE_INTEGER. */
export const MAX_THRESHOLD_VND = 1_000_000_000_000;
export const MAX_SOURCE_CODE_POINTS = 512;
/** Also declared inline on listSettlementThresholds so the contract and runtime agree. */
export const MAX_PAGE = 100000;

// Field names only: submitted values never enter an error body.
export function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Ngưỡng chuyển tiền không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

/** Calendar date at UTC midnight; rejects impossible dates such as 2026-02-30. */
function date(value: unknown, field: string): Date {
  const d = typeof value === 'string' && DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) invalid(field);
  return d;
}

/**
 * Strict create body (D3): closed key set, an integer VND amount and a required source. The body
 * reader has already turned any number literal that is not a plain integer (`1.0`, `1e6`) into NaN,
 * so a rounded value can never pass as an integer here.
 */
export function thresholdInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const raw = body as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!THRESHOLD_FIELDS.has(key)) invalid(key === '' ? 'body' : key, 'UNKNOWN_FIELD');
  }
  const b = (key: string) => (Object.hasOwn(raw, key) ? raw[key] : undefined);
  const account = b('carrier_account_id');
  if (typeof account !== 'string' || !UUID.test(account)) invalid('carrier_account_id');
  const amount = b('minimum_remittance_vnd');
  if (
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    amount > MAX_THRESHOLD_VND
  )
    invalid('minimum_remittance_vnd');
  const rawSource = b('source_reference');
  // Checked on the submitted value in code points, as the contract and VARCHAR(512) count them;
  // trimming only follows a value the contract already accepts.
  if (
    typeof rawSource !== 'string' ||
    [...rawSource].length > MAX_SOURCE_CODE_POINTS ||
    /\p{Cc}/u.test(rawSource)
  )
    invalid('source_reference');
  const source = rawSource.trim();
  if (!source) invalid('source_reference');
  return {
    carrier_account_id: account.toLowerCase(),
    minimum_remittance_vnd: amount,
    source_reference: source,
    effective_from: date(b('effective_from'), 'effective_from'),
  };
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/** Optional account filter plus the shared page/page_size convention (default 50, max 200). */
export function listInput(query: Record<string, unknown>) {
  const read = (key: string) => (Object.hasOwn(query, key) ? query[key] : undefined);
  const account = read('carrier_account_id');
  if (account !== undefined && (typeof account !== 'string' || !UUID.test(account)))
    invalid('carrier_account_id');
  return {
    carrier_account_id: account === undefined ? undefined : account.toLowerCase(),
    page: positive(read('page'), 1, MAX_PAGE, 'page'),
    page_size: positive(read('page_size'), 50, 200, 'page_size'),
  };
}

/** D13: the effective lookup needs one account and one calendar date; nothing else is accepted. */
export function effectiveInput(query: Record<string, unknown>) {
  for (const key of Object.keys(query)) {
    if (key !== 'carrier_account_id' && key !== 'on')
      invalid(key === '' ? 'query' : key, 'UNKNOWN_FIELD');
  }
  const account = query.carrier_account_id;
  if (typeof account !== 'string' || !UUID.test(account)) invalid('carrier_account_id');
  return { carrier_account_id: account.toLowerCase(), on: date(query.on, 'on') };
}

export type ThresholdInput = ReturnType<typeof thresholdInput>;
export type EffectiveInput = ReturnType<typeof effectiveInput>;
export type ListInput = ReturnType<typeof listInput>;
