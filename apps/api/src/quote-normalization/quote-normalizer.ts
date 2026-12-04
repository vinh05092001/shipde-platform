import { CATALOG_REVISION } from '@shipde/contracts';
import {
  QuoteShapeError,
  readCode,
  readCount,
  readDateTime,
  readList,
  readRecord,
  readVnd,
} from './quote-wire';

/** FEAT-CAR-01 fee component catalog this vocabulary mirrors, in display order. */
export const FEE_CATALOG_REVISION = CATALOG_REVISION;

export type FeeCategory = 'BASE' | 'SURCHARGE' | 'COD' | 'INSURANCE' | 'RETURN' | 'VAT';

const FEE_COMPONENTS = new Map<string, { category: FeeCategory; vat_applicable: boolean }>([
  ['BASE_FREIGHT', { category: 'BASE', vat_applicable: true }],
  ['SURCHARGE', { category: 'SURCHARGE', vat_applicable: true }],
  ['REMOTE_AREA_SURCHARGE', { category: 'SURCHARGE', vat_applicable: true }],
  ['COD_FEE', { category: 'COD', vat_applicable: true }],
  ['INSURANCE_FEE', { category: 'INSURANCE', vat_applicable: true }],
  ['RETURN_FEE', { category: 'RETURN', vat_applicable: true }],
  ['OTHER_FEE', { category: 'SURCHARGE', vat_applicable: true }],
  ['VAT', { category: 'VAT', vat_applicable: false }],
]);
const FEE_ORDER = [...FEE_COMPONENTS.keys()];

/** D7: platform policy when the carrier states no expiry, and the longest a price may live. */
export const PLATFORM_QUOTE_TTL_MS = 15 * 60_000;
export const MAX_QUOTE_TTL_MS = 24 * 60 * 60_000;

const MAX_FEE_LINES = 16;
export const MAX_SLA_DAYS = 60;
const SERVICE_CODE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FEE_CODE = /^[A-Z][A-Z_]{0,39}$/;
const QUOTE_KEYS = [
  'service_code',
  'fees',
  'total_fee_vnd',
  'vat_included',
  'estimated_delivery_at',
  'sla_days',
  'pickup_window',
  'expires_at',
] as const;

export type VatState = 'SEPARATE' | 'INCLUDED' | 'EXCLUDED' | 'UNKNOWN';

export interface NormalizedFeeComponent {
  readonly code: string;
  readonly category: FeeCategory;
  readonly amount_vnd: number;
  readonly vat_applicable: boolean;
}

export interface NormalizedQuote {
  readonly service_code: string;
  readonly fee_catalog_revision: string;
  readonly components: readonly NormalizedFeeComponent[];
  /** Known only when VAT is a separate line or stated as excluded (D5). */
  readonly subtotal_excl_vat_vnd: number | null;
  readonly vat: { readonly state: VatState; readonly amount_vnd: number | null };
  /** The carrier's total, checked against the lines (BR-SEL-01 compares this). */
  readonly total_payable_vnd: number;
  readonly sla: {
    readonly estimated_delivery_at: string | null;
    readonly min_days: number | null;
    readonly max_days: number | null;
  };
  readonly pickup_window: { readonly start_at: string; readonly end_at: string } | null;
  readonly received_at: string;
  readonly expires_at: string;
  readonly expiry_source: 'PROVIDER' | 'PLATFORM_POLICY';
}

export type QuoteNormalization =
  | { readonly ok: true; readonly quote: NormalizedQuote }
  | { readonly ok: false; readonly reason_code: 'INVALID_RESPONSE'; readonly field: string };

export interface NormalizeContext {
  /** When Ship Dễ received the carrier answer, epoch milliseconds. */
  receivedAtMs: number;
}

function iso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

function readFees(value: unknown): NormalizedFeeComponent[] {
  const byCode = new Map<string, number>();
  readList(value, 'fees', MAX_FEE_LINES).forEach((item, index) => {
    const field = `fees[${index}]`;
    const line = readRecord(item, field, ['code', 'amount_vnd']);
    const code = readCode(line.get('code'), `${field}.code`, FEE_CODE);
    if (!FEE_COMPONENTS.has(code) || byCode.has(code)) {
      throw new QuoteShapeError(`${field}.code`);
    }
    byCode.set(code, readVnd(line.get('amount_vnd'), `${field}.amount_vnd`));
  });
  if (!byCode.has('BASE_FREIGHT')) throw new QuoteShapeError('fees');
  return FEE_ORDER.filter((code) => byCode.has(code)).map((code) => {
    const meta = FEE_COMPONENTS.get(code)!;
    return { code, ...meta, amount_vnd: byCode.get(code)! };
  });
}

/** Exact integer sum; anything past the safe range fails closed on `field`. */
function safeSum(amounts: number[], field: string): number {
  let total = 0;
  for (const amount of amounts) {
    total += amount;
    if (!Number.isSafeInteger(total)) throw new QuoteShapeError(field);
  }
  return total;
}

function readVat(
  components: NormalizedFeeComponent[],
  flag: unknown
): { state: VatState; amount_vnd: number | null } {
  const line = components.find((component) => component.code === 'VAT');
  if (flag !== undefined && (typeof flag !== 'boolean' || line)) {
    throw new QuoteShapeError('vat_included');
  }
  if (line) return { state: 'SEPARATE', amount_vnd: line.amount_vnd };
  if (flag === true) return { state: 'INCLUDED', amount_vnd: null };
  if (flag === false) return { state: 'EXCLUDED', amount_vnd: null };
  return { state: 'UNKNOWN', amount_vnd: null };
}

function optional<T>(value: unknown, read: (present: unknown) => T): T | null {
  return value === undefined || value === null ? null : read(value);
}

function readSla(fields: Map<string, unknown>): NormalizedQuote['sla'] {
  const edd = optional(fields.get('estimated_delivery_at'), (value) =>
    iso(readDateTime(value, 'estimated_delivery_at'))
  );
  const days = optional(fields.get('sla_days'), (value) => {
    const record = readRecord(value, 'sla_days', ['min_days', 'max_days']);
    const min = readCount(record.get('min_days'), 'sla_days.min_days', MAX_SLA_DAYS);
    const max = readCount(record.get('max_days'), 'sla_days.max_days', MAX_SLA_DAYS);
    if (min > max) throw new QuoteShapeError('sla_days');
    return { min, max };
  });
  return {
    estimated_delivery_at: edd,
    min_days: days?.min ?? null,
    max_days: days?.max ?? null,
  };
}

function readPickupWindow(value: unknown): NormalizedQuote['pickup_window'] {
  return optional(value, (present) => {
    const record = readRecord(present, 'pickup_window', ['start_at', 'end_at']);
    const start = readDateTime(record.get('start_at'), 'pickup_window.start_at');
    const end = readDateTime(record.get('end_at'), 'pickup_window.end_at');
    if (start >= end) throw new QuoteShapeError('pickup_window');
    return { start_at: iso(start), end_at: iso(end) };
  });
}

function readExpiry(
  value: unknown,
  receivedAtMs: number
): Pick<NormalizedQuote, 'expires_at' | 'expiry_source'> {
  const provided = optional(value, (present) => readDateTime(present, 'expires_at'));
  const ceiling = receivedAtMs + MAX_QUOTE_TTL_MS;
  if (provided === null) {
    return {
      expires_at: iso(receivedAtMs + PLATFORM_QUOTE_TTL_MS),
      expiry_source: 'PLATFORM_POLICY',
    };
  }
  if (provided > ceiling) return { expires_at: iso(ceiling), expiry_source: 'PLATFORM_POLICY' };
  return { expires_at: iso(provided), expiry_source: 'PROVIDER' };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

function buildQuote(raw: unknown, receivedAtMs: number): NormalizedQuote {
  const fields = readRecord(raw, '$', QUOTE_KEYS);
  const serviceCode = readCode(fields.get('service_code'), 'service_code', SERVICE_CODE);
  const components = readFees(fields.get('fees'));
  const stated = readVnd(fields.get('total_fee_vnd'), 'total_fee_vnd');
  const lineTotal = safeSum(
    components.map((component) => component.amount_vnd),
    'total_fee_vnd'
  );
  if (lineTotal !== stated) throw new QuoteShapeError('total_fee_vnd');
  const vat = readVat(components, fields.get('vat_included'));
  const subtotal =
    vat.state === 'SEPARATE' || vat.state === 'EXCLUDED' ? stated - (vat.amount_vnd ?? 0) : null;
  return {
    service_code: serviceCode,
    fee_catalog_revision: FEE_CATALOG_REVISION,
    components,
    subtotal_excl_vat_vnd: subtotal,
    vat,
    total_payable_vnd: stated,
    sla: readSla(fields),
    pickup_window: readPickupWindow(fields.get('pickup_window')),
    received_at: iso(receivedAtMs),
    ...readExpiry(fields.get('expires_at'), receivedAtMs),
  };
}

/**
 * FEAT-QTE-02: turn one carrier quote option into the normalized view (D2–D7). The raw answer is
 * only read (BR-QTE-01); any malformed field yields INVALID_RESPONSE naming that field only.
 */
export function normalizeCarrierQuote(raw: unknown, context: NormalizeContext): QuoteNormalization {
  const { receivedAtMs } = context;
  if (!Number.isSafeInteger(receivedAtMs) || receivedAtMs < 0) {
    throw new TypeError('receivedAtMs must be a non-negative integer epoch');
  }
  try {
    return deepFreeze({ ok: true, quote: buildQuote(raw, receivedAtMs) });
  } catch (error) {
    if (error instanceof QuoteShapeError) {
      return Object.freeze({ ok: false, reason_code: 'INVALID_RESPONSE', field: error.field });
    }
    throw error;
  }
}

/** BR-QTE-03: a quote is EXPIRED at or after its expiry, or when the clock is not a number. */
export function quoteState(quote: NormalizedQuote, nowMs: number): 'AVAILABLE' | 'EXPIRED' {
  if (!Number.isFinite(nowMs)) return 'EXPIRED';
  return nowMs < Date.parse(quote.expires_at) ? 'AVAILABLE' : 'EXPIRED';
}
