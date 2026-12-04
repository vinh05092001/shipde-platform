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
import type { QuoteAddress, QuoteAddressIds, QuoteAddressRefusal } from './quote-address';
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

/**
 * Untrusted adapter output: reads every field exactly once (a getter cannot pass validation and
 * then hand back something else) and returns the copy that was checked. An option that is not a
 * known code, a whole bounded VND fee, a strict expiry and a valid SLA is undefined.
 */
function readOption(o: CarrierQuoteOption): QuotedOption | undefined {
  if (typeof o !== 'object' || o === null) return undefined;
  const { service_code, total_fee_vnd, expires_at } = o;
  const sla_days = slaDays(o.sla_days);
  const ok =
    typeof service_code === 'string' &&
    CODE.test(service_code) &&
    Number.isSafeInteger(total_fee_vnd) &&
    total_fee_vnd >= 0 &&
    total_fee_vnd <= MAX_FEE_VND &&
    (expires_at === null || dateTime(expires_at)) &&
    sla_days !== undefined;
  return ok ? { service_code, total_fee_vnd, expires_at, sla_days } : undefined;
}

/** Any malformed field makes the whole account INVALID_RESPONSE; nothing is passed through. */
const invalid = (): Settled => ({
  availability: 'UNKNOWN_ERROR',
  reason_code: 'INVALID_RESPONSE',
  options: [],
});

function classifyOnce(outcome: CarrierQuoteOutcome, services: string[] | null): Settled {
  if (typeof outcome !== 'object' || outcome === null) return invalid();
  const kind = outcome.kind;
  if (kind === 'UNSUPPORTED' || kind === 'ACCOUNT_ACTION_REQUIRED') {
    const reason = outcome.reason_code;
    return reasonCode(reason)
      ? { availability: kind, reason_code: reason, options: [] }
      : invalid();
  }
  if (kind !== 'QUOTED') return invalid();
  const raw: unknown = outcome.options;
  if (!Array.isArray(raw)) return invalid();
  const read: QuotedOption[] = [];
  for (let i = 0; i < raw.length; i++) {
    const option = readOption(raw[i] as CarrierQuoteOption);
    if (!option) return invalid();
    read.push(option);
  }
  const options = read.filter((o) => !services || services.includes(o.service_code));
  if (!options.length)
    return { availability: 'UNSUPPORTED', reason_code: 'NO_MATCHING_SERVICE', options };
  return { availability: 'AVAILABLE', reason_code: null, options };
}

/** D6 error boundary: whatever the adapter's answer does when read, only its own account fails. */
function classify(outcome: CarrierQuoteOutcome, services: string[] | null): Settled {
  try {
    return classifyOnce(outcome, services);
  } catch {
    return invalid();
  }
}

/**
 * Asks one account and settles at its own deadline even when the adapter ignores the abort:
 * the race, not the adapter, decides when this account stops counting.
 */
async function quoteOne(
  client: CarrierQuoteClient,
  account: QuoteAccount,
  request: LiveQuoteRequest,
  timeoutMs: number,
  address: QuoteAddressIds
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
          .then(() => client.quote(account, request, controller.signal, address))
          .then(
            (outcome) => classify(outcome, request.service_codes),
            (err: unknown): Settled => ({
              availability: 'UNKNOWN_ERROR',
              reason_code:
                err instanceof AdapterUnavailableError ? 'ADAPTER_UNAVAILABLE' : 'PROVIDER_ERROR',
              options: [],
            })
          )
          // Isolation even if the error mapping itself throws (a hostile `instanceof`).
          .catch(
            (): Settled => ({
              availability: 'UNKNOWN_ERROR',
              reason_code: 'PROVIDER_ERROR',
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

/** An account whose carrier has no identifiers for the address: answered here, never asked. */
function notAsked(account: QuoteAccount, refusal: QuoteAddressRefusal): AccountQuoteResult {
  return {
    carrier_account_id: account.id,
    carrier_code: account.carrier_code,
    availability: refusal.availability,
    reason_code: refusal.reason_code,
    latency_ms: 0,
    options: [],
  };
}

/** Fails closed: a carrier the address map does not cover is a missing mapping, not a call. */
const UNRESOLVED: QuoteAddressRefusal = {
  availability: 'UNKNOWN_ERROR',
  reason_code: 'ADDRESS_MAPPING_UNAVAILABLE',
};

/**
 * Fans one request out to every account at once. Each account gets min(account timeout, time left
 * in the budget measured from `startedAt`), so no account can hold the response past the budget.
 * Only accounts whose carrier resolved both ends in `addresses` are asked (FEAT-ADR-02 D10); the
 * others answer their refusal in place, so results keep the accounts' order.
 */
export function fanOutQuotes(
  client: CarrierQuoteClient,
  accounts: QuoteAccount[],
  request: LiveQuoteRequest,
  limits: FanoutLimits,
  startedAt: number,
  addresses: ReadonlyMap<string, QuoteAddress>
): Promise<AccountQuoteResult[]> {
  const left = Math.max(0, startedAt + limits.budgetMs - Date.now());
  const timeoutMs = Math.min(limits.accountTimeoutMs, left);
  return Promise.all(
    accounts.map((a) => {
      const address = addresses.get(a.carrier_code);
      if (!address) return notAsked(a, UNRESOLVED);
      if ('refusal' in address) return notAsked(a, address.refusal);
      return quoteOne(client, a, request, timeoutMs, address.ids);
    })
  );
}
