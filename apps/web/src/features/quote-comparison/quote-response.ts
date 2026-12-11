import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { decodeNormalizedQuoteOption } from '@/features/live-quotes/normalized-quote';
import { decodeFacts } from './quote-facts';
import type {
  QuoteBadge,
  QuoteCarrier,
  LiveQuoteAvailability,
  QuoteSlaDays,
  LiveQuoteOption,
  LiveQuoteResult,
  ComparedQuoteOption,
  QuoteComparisonData,
} from './quote-types';
const CARRIER_SET = new Set<string>(['GHN', 'GHTK', 'VIETTEL_POST', 'JT']);
const AVAIL_SET = new Set<string>([
  'AVAILABLE',
  'UNSUPPORTED',
  'UNKNOWN_ERROR',
  'ACCOUNT_ACTION_REQUIRED',
]);
const BADGE_SET = new Set<string>(['CHEAPEST', 'FASTEST', 'BALANCED']);

const SLA_KEYS = ['min_days', 'max_days'];
const LIVE_OPT_KEYS = ['service_code', 'total_fee_vnd', 'expires_at', 'sla_days'];
const LIVE_OPT_NORMALIZED_KEYS = [...LIVE_OPT_KEYS, 'normalized'];
const LIVE_RES_KEYS = [
  'carrier_account_id',
  'carrier_code',
  'availability',
  'reason_code',
  'latency_ms',
  'options',
];
const COMPARED_OPT_KEYS = [
  'carrier_account_id',
  'carrier_code',
  'service_code',
  'total_fee_vnd',
  'sla_days',
  'expires_at',
  'balanced_score',
  'badges',
  'historical_performance',
];
const HISTORY_KEYS = ['available', 'reason_code'];
const DATA_KEYS = ['results', 'truncated', 'compared_at', 'options', 'history'];

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

function decodeSla(raw: unknown): QuoteSlaDays | null | undefined {
  if (raw === null) return null;
  if (!isObject(raw) || !closed(raw, SLA_KEYS)) return undefined;
  const min = raw.min_days;
  const max = raw.max_days;
  if (
    typeof min !== 'number' ||
    !Number.isSafeInteger(min) ||
    min < 0 ||
    min > 60 ||
    typeof max !== 'number' ||
    !Number.isSafeInteger(max) ||
    max < min ||
    max > 60
  ) {
    return undefined;
  }
  return { min_days: min, max_days: max };
}

function decodeLiveOption(raw: unknown): LiveQuoteOption | null {
  if (!isObject(raw)) return null;
  const hasNormalized = Object.hasOwn(raw, 'normalized');
  if (!closed(raw, hasNormalized ? LIVE_OPT_NORMALIZED_KEYS : LIVE_OPT_KEYS)) return null;
  if (!isNonEmpty(raw.service_code)) return null;
  if (
    typeof raw.total_fee_vnd !== 'number' ||
    !Number.isSafeInteger(raw.total_fee_vnd) ||
    raw.total_fee_vnd < 0
  ) {
    return null;
  }
  if (raw.expires_at !== null && !isNonEmpty(raw.expires_at)) return null;
  const sla = decodeSla(raw.sla_days);
  if (sla === undefined) return null;
  const base: LiveQuoteOption = {
    service_code: raw.service_code,
    total_fee_vnd: raw.total_fee_vnd,
    expires_at: raw.expires_at as string | null,
    sla_days: sla,
  };
  if (!hasNormalized) return base;
  const normalized = decodeNormalizedQuoteOption(raw.normalized, base);
  if (!normalized) return null;
  return { ...base, normalized };
}

function decodeLiveResult(raw: unknown): LiveQuoteResult | null {
  if (
    !isObject(raw) ||
    !closed(
      raw,
      Object.hasOwn(raw, 'refusal_message') ? [...LIVE_RES_KEYS, 'refusal_message'] : LIVE_RES_KEYS
    )
  )
    return null;
  if (
    Object.hasOwn(raw, 'refusal_message') &&
    (!isNonEmpty(raw.refusal_message) ||
      raw.refusal_message.length > 256 ||
      raw.availability === 'AVAILABLE')
  )
    return null;
  if (!isUuid(raw.carrier_account_id)) return null;
  if (typeof raw.carrier_code !== 'string' || !CARRIER_SET.has(raw.carrier_code)) return null;
  if (typeof raw.availability !== 'string' || !AVAIL_SET.has(raw.availability)) return null;
  if (raw.reason_code !== null && !isNonEmpty(raw.reason_code)) return null;
  if (
    typeof raw.latency_ms !== 'number' ||
    !Number.isFinite(raw.latency_ms) ||
    raw.latency_ms < 0
  ) {
    return null;
  }
  if (!Array.isArray(raw.options)) return null;
  const options: LiveQuoteOption[] = [];
  for (const item of raw.options) {
    const decoded = decodeLiveOption(item);
    if (!decoded) return null;
    options.push(decoded);
  }
  return {
    carrier_account_id: raw.carrier_account_id as string,
    carrier_code: raw.carrier_code as QuoteCarrier,
    availability: raw.availability as LiveQuoteAvailability,
    reason_code: raw.reason_code as string | null,
    ...(isNonEmpty(raw.refusal_message) && { refusal_message: raw.refusal_message }),
    latency_ms: raw.latency_ms,
    options,
  };
}

export function decodeComparedOption(raw: unknown): ComparedQuoteOption | null {
  if (!isObject(raw)) return null;
  const facts = decodeFacts(raw, COMPARED_OPT_KEYS);
  if (!facts) return null;
  if (!isUuid(raw.carrier_account_id)) return null;
  if (typeof raw.carrier_code !== 'string' || !CARRIER_SET.has(raw.carrier_code)) return null;
  if (!isNonEmpty(raw.service_code)) return null;
  if (
    typeof raw.total_fee_vnd !== 'number' ||
    !Number.isSafeInteger(raw.total_fee_vnd) ||
    raw.total_fee_vnd < 0
  ) {
    return null;
  }
  const sla = decodeSla(raw.sla_days);
  if (sla === undefined) return null;
  if (raw.expires_at !== null && !isNonEmpty(raw.expires_at)) return null;

  let score: number | null;
  if (raw.balanced_score === null) {
    score = null;
  } else if (
    typeof raw.balanced_score === 'number' &&
    Number.isSafeInteger(raw.balanced_score) &&
    raw.balanced_score >= 0 &&
    raw.balanced_score <= 100
  ) {
    score = raw.balanced_score;
  } else {
    return null;
  }

  // D3: option without SLA cannot carry balanced_score, FASTEST, or BALANCED
  if (!Array.isArray(raw.badges)) return null;
  const badges: QuoteBadge[] = [];
  for (const b of raw.badges) {
    if (typeof b !== 'string' || !BADGE_SET.has(b)) return null;
    badges.push(b as QuoteBadge);
  }
  if (
    sla === null &&
    (score !== null || badges.includes('FASTEST') || badges.includes('BALANCED'))
  ) {
    return null;
  }
  if (raw.historical_performance !== null) return null;

  return {
    carrier_account_id: raw.carrier_account_id as string,
    carrier_code: raw.carrier_code as QuoteCarrier,
    service_code: raw.service_code,
    total_fee_vnd: raw.total_fee_vnd,
    sla_days: sla,
    expires_at: raw.expires_at as string | null,
    ...facts,
    balanced_score: score,
    badges,
    historical_performance: null,
  };
}

export function decodeQuoteComparison(raw: unknown): QuoteComparisonData | null {
  if (!isObject(raw) || !closed(raw, DATA_KEYS)) return null;
  if (!Array.isArray(raw.results) || typeof raw.truncated !== 'boolean') return null;
  if (!isNonEmpty(raw.compared_at) || !Array.isArray(raw.options)) return null;
  if (!isObject(raw.history) || !closed(raw.history, HISTORY_KEYS)) return null;
  if (
    raw.history.available !== false ||
    raw.history.reason_code !== 'PERFORMANCE_SOURCE_UNAVAILABLE'
  ) {
    return null;
  }

  const results: LiveQuoteResult[] = [];
  for (const item of raw.results) {
    const decoded = decodeLiveResult(item);
    if (!decoded) return null;
    results.push(decoded);
  }

  const options: ComparedQuoteOption[] = [];
  for (const item of raw.options) {
    const decoded = decodeComparedOption(item);
    if (!decoded) return null;
    options.push(decoded);
  }

  return {
    results,
    truncated: raw.truncated,
    compared_at: raw.compared_at,
    options,
    history: { available: false, reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE' },
  };
}
