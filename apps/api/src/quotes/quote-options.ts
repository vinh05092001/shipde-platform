import type { NormalizedQuoteFeeComponent, NormalizedQuoteOption } from '@shipde/contracts';
import {
  MAX_SLA_DAYS,
  normalizeCarrierQuote,
  quoteState,
} from '../quote-normalization/quote-normalizer';
import { readCount, readRecord } from '../quote-normalization/quote-wire';
import type { CarrierQuoteOption, QuotedOption, SlaDays } from './carrier-quote-client';

/** Same pattern as LiveQuoteRequest.service_codes, so every answered option can be filtered. */
export const OPTION_SERVICE_CODE = /^[A-Za-z0-9_-]{1,32}$/;
export const MAX_QUOTE_FEE_VND = 1_000_000_000;
export const MAX_QUOTE_OPTIONS = 32;

const D2_ONLY_KEYS = ['fees', 'vat_included', 'estimated_delivery_at', 'pickup_window'] as const;
const ALLOWED_OPTION_KEYS: readonly string[] = [
  'service_code',
  'total_fee_vnd',
  'expires_at',
  'sla_days',
  ...D2_ONLY_KEYS,
];

/** RFC 3339 date-time for legacy partial options: full date, time and offset; any fractional digits. */
const LEGACY_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

/**
 * Legacy QTE-01 D9 date-time check: rejects date-only values and impossible calendar dates, and
 * accepts second 60 only at a real UTC leap-second position (June 30 or December 31 23:59:60 UTC).
 */
function legacyDateTime(value: unknown): boolean {
  const m = typeof value === 'string' ? LEGACY_DATE_TIME.exec(value) : null;
  if (!m) return false;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const sign = m[7] === '-' ? -1 : 1;
  const [oh, om] = [Number(m[8] ?? 0), Number(m[9] ?? 0)];
  if (s > 60 || oh > 23 || om > 59) return false;
  const t = new Date(0);
  t.setUTCFullYear(y, mo - 1, d);
  t.setUTCHours(h, mi, 0);
  const real =
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === mo - 1 &&
    t.getUTCDate() === d &&
    t.getUTCHours() === h &&
    t.getUTCMinutes() === mi;
  if (!real || s < 60) return real;
  const utc = new Date(t.getTime() - sign * (oh * 60 + om) * 60_000);
  const month = utc.getUTCMonth();
  return (
    utc.getUTCHours() === 23 &&
    utc.getUTCMinutes() === 59 &&
    ((month === 5 && utc.getUTCDate() === 30) || (month === 11 && utc.getUTCDate() === 31))
  );
}

/**
 * Absent or null is "no SLA stated"; anything else must be the QTE-02 `sla_days` shape: exactly
 * `min_days` and `max_days`, whole days 0..60, min <= max. `undefined` marks a malformed value.
 */
function readLegacySlaDays(value: unknown): SlaDays | null | undefined {
  if (value === undefined || value === null) return null;
  try {
    const sla = readRecord(value, 'sla_days', ['min_days', 'max_days']);
    const min_days = readCount(sla.get('min_days'), 'sla_days.min_days', MAX_SLA_DAYS);
    const max_days = readCount(sla.get('max_days'), 'sla_days.max_days', MAX_SLA_DAYS);
    return min_days <= max_days ? { min_days, max_days } : undefined;
  } catch {
    return undefined;
  }
}

/** True when any D2-only property is explicitly present (non-undefined value or accessor). */
function hasExplicitD2Payload(raw: object): boolean {
  for (const key of D2_ONLY_KEYS) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc) continue;
    if (!('value' in desc) || desc.value !== undefined) return true;
  }
  return false;
}

/**
 * FEAT-QTE-02 A2: normalizes one D2 carrier option using the merged A1 normalizer and `quoteState`
 * at `receivedAtMs`. Enforces the live-quote service code and VND bounds without mutating `raw`.
 */
function readNormalizedOption(raw: unknown, receivedAtMs: number): QuotedOption | undefined {
  const result = normalizeCarrierQuote(raw, { receivedAtMs });
  if (!result.ok) return undefined;
  const quote = result.quote;
  if (
    !OPTION_SERVICE_CODE.test(quote.service_code) ||
    quote.total_payable_vnd > MAX_QUOTE_FEE_VND
  ) {
    return undefined;
  }
  const normalized: NormalizedQuoteOption = {
    service_code: quote.service_code,
    fee_catalog_revision: quote.fee_catalog_revision,
    components: quote.components.map((c) => ({
      code: c.code as NormalizedQuoteFeeComponent['code'],
      category: c.category,
      amount_vnd: c.amount_vnd,
      vat_applicable: c.vat_applicable,
    })),
    subtotal_excl_vat_vnd: quote.subtotal_excl_vat_vnd,
    vat: { state: quote.vat.state, amount_vnd: quote.vat.amount_vnd },
    total_payable_vnd: quote.total_payable_vnd,
    sla: {
      estimated_delivery_at: quote.sla.estimated_delivery_at,
      min_days: quote.sla.min_days,
      max_days: quote.sla.max_days,
    },
    pickup_window: quote.pickup_window
      ? { start_at: quote.pickup_window.start_at, end_at: quote.pickup_window.end_at }
      : null,
    received_at: quote.received_at,
    expires_at: quote.expires_at,
    expiry_source: quote.expiry_source,
    state: quoteState(quote, receivedAtMs),
  };
  const { min_days, max_days } = quote.sla;
  const sla_days = min_days === null || max_days === null ? null : { min_days, max_days };
  return {
    service_code: quote.service_code,
    total_fee_vnd: quote.total_payable_vnd,
    expires_at: quote.expires_at,
    sla_days,
    normalized,
  };
}

/**
 * Untrusted adapter option reader. Distinguishes legacy partial options (no D2 keys present, exact
 * 4 QTE-01/SEL-01 wire fields read once each) from explicit D2 options (normalized via A1
 * `normalizeCarrierQuote` + `quoteState`). Unknown/raw keys or non-plain objects always fail closed.
 */
function readQuoteOption(raw: unknown, receivedAtMs: number): QuotedOption | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return undefined;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string' || !ALLOWED_OPTION_KEYS.includes(key)) return undefined;
  }
  if (hasExplicitD2Payload(raw)) {
    return readNormalizedOption(raw, receivedAtMs);
  }
  const o = raw as CarrierQuoteOption;
  const { service_code, total_fee_vnd, expires_at } = o;
  const sla_days = readLegacySlaDays(o.sla_days);
  const ok =
    typeof service_code === 'string' &&
    OPTION_SERVICE_CODE.test(service_code) &&
    Number.isSafeInteger(total_fee_vnd) &&
    total_fee_vnd >= 0 &&
    total_fee_vnd <= MAX_QUOTE_FEE_VND &&
    (expires_at === null || legacyDateTime(expires_at)) &&
    sla_days !== undefined;
  return ok
    ? { service_code, total_fee_vnd, expires_at: expires_at as string | null, sla_days }
    : undefined;
}

/**
 * Validates and normalizes every option an account returned at `receivedAtMs`. One malformed
 * option, sparse array, or list exceeding `MAX_QUOTE_OPTIONS` rejects the entire account (null).
 */
export function readQuoteOptions(raw: unknown, receivedAtMs: number): QuotedOption[] | null {
  if (
    !Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Array.prototype ||
    raw.length > MAX_QUOTE_OPTIONS ||
    Reflect.ownKeys(raw).length !== raw.length + 1
  ) {
    return null;
  }
  const options: QuotedOption[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const option = readQuoteOption(raw[i], receivedAtMs);
    if (!option) return null;
    options.push(option);
  }
  return options;
}
