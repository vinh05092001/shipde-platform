import {
  AdapterUnavailableError,
  type CarrierQuoteClient,
  type CarrierQuoteOption,
  type CarrierQuoteOutcome,
  type QuoteAccount,
  type QuotedOption,
  type SlaDays,
} from './carrier-quote-client';
import { MAX_SLA_DAYS } from '../quote-normalization/quote-normalizer';
import { readCount, readRecord } from '../quote-normalization/quote-wire';
import type { LiveQuoteRequest } from './quote-input';

/** CarrierQuote.availability (DATA-DICTIONARY Quote); a timeout is never UNSUPPORTED (BR-AVL-02). */
export type Availability =
  | 'AVAILABLE'
  | 'UNSUPPORTED'
  | 'UNKNOWN_ERROR'
  | 'ACCOUNT_ACTION_REQUIRED';

export interface AccountQuoteResult {
  carrier_account_id: string;
  carrier_code: QuoteAccount['carrier_code'];
  availability: Availability;
  reason_code: string | null;
  latency_ms: number;
  options: QuotedOption[];
}

export interface FanoutLimits {
  /** Per-account ceiling (D3). */
  accountTimeoutMs: number;
  /** Whole-request budget, default 8 s (SECURITY-NFR-OBSERVABILITY NFR targets). */
  budgetMs: number;
}

export const DEFAULT_LIMITS: FanoutLimits = { accountTimeoutMs: 6000, budgetMs: 8000 };

type Settled = Pick<AccountQuoteResult, 'availability' | 'reason_code' | 'options'>;

const CODE = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_FEE_VND = 1_000_000_000;
/** RFC 3339 date-time: full date, time and offset; any number of fractional-second digits. */
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

/**
 * A date-only value is not an expiry, and an impossible date (2026-02-30) is malformed: the parsed
 * components must round-trip. Second 60 is accepted only where a leap second can sit: 23:59:60 UTC
 * (after applying the offset) on June 30 or December 31.
 */
function dateTime(value: unknown): boolean {
  const m = typeof value === 'string' ? DATE_TIME.exec(value) : null;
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

/** A carrier reason is a string in the declared code set; anything else is malformed. */
function reasonCode(value: unknown): value is string {
  return typeof value === 'string' && CODE.test(value);
}

/**
 * Absent or null is "no SLA stated"; anything else must be the QTE-02 `sla_days` shape: exactly
 * `min_days` and `max_days`, whole days 0..60, min <= max. `undefined` marks a malformed value.
 */
function slaDays(value: unknown): SlaDays | null | undefined {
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

/** Untrusted adapter output: an option that is not a whole, bounded VND fee is a provider error. */
function validOption(o: CarrierQuoteOption): boolean {
  return (
    typeof o?.service_code === 'string' &&
    slaDays(o.sla_days) !== undefined &&
    CODE.test(o.service_code) &&
    Number.isSafeInteger(o.total_fee_vnd) &&
    o.total_fee_vnd >= 0 &&
    o.total_fee_vnd <= MAX_FEE_VND &&
    (o.expires_at === null || dateTime(o.expires_at))
  );
}

/** Any malformed field makes the whole account INVALID_RESPONSE; nothing is passed through. */
const invalid = (): Settled => ({
  availability: 'UNKNOWN_ERROR',
  reason_code: 'INVALID_RESPONSE',
  options: [],
});

function classify(outcome: CarrierQuoteOutcome, services: string[] | null): Settled {
  if (outcome?.kind === 'UNSUPPORTED' || outcome?.kind === 'ACCOUNT_ACTION_REQUIRED') {
    if (!reasonCode(outcome.reason_code)) return invalid();
    return { availability: outcome.kind, reason_code: outcome.reason_code, options: [] };
  }
  if (outcome?.kind !== 'QUOTED' || !Array.isArray(outcome.options)) return invalid();
  if (!outcome.options.every(validOption)) return invalid();
  const options = outcome.options
    .filter((o) => !services || services.includes(o.service_code))
    .map((o) => ({
      service_code: o.service_code,
      total_fee_vnd: o.total_fee_vnd,
      expires_at: o.expires_at,
      sla_days: slaDays(o.sla_days) ?? null,
    }));
  if (!options.length)
    return { availability: 'UNSUPPORTED', reason_code: 'NO_MATCHING_SERVICE', options };
  return { availability: 'AVAILABLE', reason_code: null, options };
}

/**
 * Asks one account and settles at its own deadline even when the adapter ignores the abort:
 * the race, not the adapter, decides when this account stops counting.
 */
async function quoteOne(
  client: CarrierQuoteClient,
  account: QuoteAccount,
  request: LiveQuoteRequest,
  timeoutMs: number
): Promise<AccountQuoteResult> {
  const started = Date.now();
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<Settled>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ availability: 'UNKNOWN_ERROR', reason_code: 'TIMEOUT', options: [] });
    }, timeoutMs);
  });
  // An exhausted budget never reaches the carrier.
  const answered =
    timeoutMs > 0
      ? Promise.resolve()
          .then(() => client.quote(account, request, controller.signal))
          .then(
            (outcome) => classify(outcome, request.service_codes),
            (err: unknown): Settled => ({
              availability: 'UNKNOWN_ERROR',
              reason_code:
                err instanceof AdapterUnavailableError ? 'ADAPTER_UNAVAILABLE' : 'PROVIDER_ERROR',
              options: [],
            })
          )
      : timedOut;
  try {
    const settled = await Promise.race([answered, timedOut]);
    return {
      carrier_account_id: account.id,
      carrier_code: account.carrier_code,
      ...settled,
      latency_ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/**
 * Fans one request out to every account at once. Each account gets min(account timeout, time left
 * in the budget measured from `startedAt`), so no account can hold the response past the budget.
 */
export function fanOutQuotes(
  client: CarrierQuoteClient,
  accounts: QuoteAccount[],
  request: LiveQuoteRequest,
  limits: FanoutLimits,
  startedAt: number
): Promise<AccountQuoteResult[]> {
  const left = Math.max(0, startedAt + limits.budgetMs - Date.now());
  const timeoutMs = Math.min(limits.accountTimeoutMs, left);
  return Promise.all(accounts.map((a) => quoteOne(client, a, request, timeoutMs)));
}
