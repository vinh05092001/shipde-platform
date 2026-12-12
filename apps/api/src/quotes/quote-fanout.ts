import {
  AdapterUnavailableError,
  InvalidCarrierQuoteResponseError,
  type CarrierQuoteClient,
  type CarrierQuoteOutcome,
  type QuoteAccount,
  type QuotedOption,
} from './carrier-quote-client';
import type { QuoteAddress, QuoteAddressIds, QuoteAddressRefusal } from './quote-address';
import type { LiveQuoteRequest } from './quote-input';
import { quoteRefusalMessage } from './quote-refusal';
import { OPTION_SERVICE_CODE, readQuoteOptions } from './quote-options';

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

export interface QuoteReceipt {
  environment?: string | null;
  delivery_supported?: boolean;
  fetched_at: string;
  refusal_message?: string;
  breakdown?: QuotedOption['normalized'];
}
type Settled = Pick<AccountQuoteResult, 'availability' | 'reason_code' | 'options'> & {
  receipt?: QuoteReceipt;
};

/** A carrier reason is a string in the declared code set; anything else is malformed. */
function reasonCode(value: unknown): value is string {
  return typeof value === 'string' && OPTION_SERVICE_CODE.test(value);
}

/** Any malformed field makes the whole account INVALID_RESPONSE; nothing is passed through. */
const invalid = (): Settled => ({
  availability: 'UNKNOWN_ERROR',
  reason_code: 'INVALID_RESPONSE',
  options: [],
});

function classifyOnce(
  outcome: CarrierQuoteOutcome,
  receivedAtMs: number,
  request: LiveQuoteRequest
): Settled {
  if (typeof outcome !== 'object' || outcome === null) return invalid();
  const kind = outcome.kind;
  const fetched_at = new Date(receivedAtMs).toISOString();
  if (kind === 'UNSUPPORTED' || kind === 'ACCOUNT_ACTION_REQUIRED' || kind === 'UNKNOWN_ERROR') {
    const reason = outcome.reason_code;
    return reasonCode(reason)
      ? {
          availability: kind,
          reason_code: reason,
          options: [],
          receipt: {
            fetched_at,
            refusal_message: quoteRefusalMessage(outcome.refusal_message, [
              request.origin.street_line,
              request.destination.street_line,
            ]),
          },
        }
      : invalid();
  }
  if (kind !== 'QUOTED') return invalid();
  const read = readQuoteOptions(outcome.options, receivedAtMs);
  if (!read) return invalid();
  const services = request.service_codes;
  const options = read.filter((o) => !services || services.includes(o.service_code));
  if (!options.length)
    return { availability: 'UNSUPPORTED', reason_code: 'NO_MATCHING_SERVICE', options };
  const receipt: QuoteReceipt = { fetched_at };
  // A carrier can itemize its single service without giving the legacy quote new expiry terms.
  const detail = outcome.single_service_detail;
  if (detail !== undefined) {
    if (read.length !== 1 || typeof detail.delivery !== 'boolean') return invalid();
    const [option] = read;
    const enriched = readQuoteOptions([{ ...option, fees: detail.fees }], receivedAtMs);
    if (!enriched?.[0].normalized) return invalid();
    receipt.breakdown = enriched[0].normalized;
    receipt.delivery_supported = detail.delivery;
  }
  return { availability: 'AVAILABLE', reason_code: null, options, receipt };
}

/** D6 error boundary: whatever the adapter's answer does when read, only its own account fails. */
function classify(
  outcome: CarrierQuoteOutcome,
  receivedAtMs: number,
  request: LiveQuoteRequest
): Settled {
  try {
    return classifyOnce(outcome, receivedAtMs, request);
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
  address: QuoteAddressIds,
  receipts?: Map<string, QuoteReceipt>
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
            (outcome) => classify(outcome, Date.now(), request),
            (err: unknown): Settled => ({
              availability: 'UNKNOWN_ERROR',
              reason_code:
                err instanceof AdapterUnavailableError
                  ? 'ADAPTER_UNAVAILABLE'
                  : err instanceof InvalidCarrierQuoteResponseError
                    ? 'INVALID_RESPONSE'
                    : 'PROVIDER_ERROR',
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
    const { receipt, ...settled } = await Promise.race([answered, timedOut]);
    if (receipt) receipts?.set(account.id, { ...receipt, environment: account.environment });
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
  addresses: ReadonlyMap<string, QuoteAddress>,
  receipts?: Map<string, QuoteReceipt>
): Promise<AccountQuoteResult[]> {
  const left = Math.max(0, startedAt + limits.budgetMs - Date.now());
  const timeoutMs = Math.min(limits.accountTimeoutMs, left);
  return Promise.all(
    accounts.map((a) => {
      const address = addresses.get(a.carrier_code);
      if (!address) return notAsked(a, UNRESOLVED);
      if ('refusal' in address) return notAsked(a, address.refusal);
      return quoteOne(client, a, request, timeoutMs, address.ids, receipts);
    })
  );
}
