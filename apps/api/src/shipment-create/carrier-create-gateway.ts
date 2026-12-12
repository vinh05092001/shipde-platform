import type { CarrierAddressIds } from '../carrier-address-mapping/carrier-address-gate';
import type { quotedRoute } from '../ghn/ghn-quoted-pickup';

/**
 * FEAT-SHP-02 carrier port for the create command (CARRIER-ADAPTER `createShipment` and
 * `findShipmentByClientRef`). Inputs are plain frozen data; outcomes are normalised here before the
 * domain trusts them, so an adapter can never hand the service a malformed or live object.
 */
export const CARRIER_CREATE_GATEWAY = Symbol('CARRIER_CREATE_GATEWAY');

export interface CarrierCreateRequest {
  merchant_id: string;
  carrier_account_id: string;
  carrier_code: string;
  service_code?: string;
  selected_quote?: Readonly<{
    expires_at_ms: number;
    route: ReturnType<typeof quotedRoute>;
    ghtk_fee_request_body?: string;
  }>;
  environment: string;
  /** Stable for the whole attempt lineage, so the carrier can find or deduplicate the order. */
  client_reference: string;
  weight_gram: number;
  length_cm: number | null;
  width_cm: number | null;
  height_cm: number | null;
  declared_value_vnd: number;
  cod_vnd: number;
  fee_payer: string;
  note: string | null;
  /** The recipient address in the carrier's identifiers, resolved before the call (FEAT-ADR-02 D10). */
  recipient_address: CarrierAddressIds;
  sender?: Readonly<{
    contact_name: string;
    contact_phone: string;
    city: string;
    district: string;
    ward: string | null;
    address_line: string;
  }> | null;
  /** GHTK pickup: the order's origin warehouse, resolved again for every attempt (FEAT-CAR-11 D2). */
  pickup?: Readonly<{
    contact_name: string;
    contact_phone: string;
    address_line: string;
    ward: string | null;
    district: string | null;
    city: string;
  }> | null;
  recipient?: Readonly<{
    recipient_name: string;
    recipient_phone: string;
    recipient_address: string;
    recipient_ward: string | null;
    recipient_province: string;
    items: readonly { name: string; quantity: number }[];
  }>;
}

export type CarrierLookupRequest = Pick<
  CarrierCreateRequest,
  'merchant_id' | 'carrier_account_id' | 'carrier_code' | 'environment' | 'client_reference'
>;

export type FailureCode =
  | 'CARRIER_REJECTED'
  | 'CARRIER_AUTH_REQUIRED'
  | 'CARRIER_UNSUPPORTED'
  | 'CARRIER_UNAVAILABLE'
  | 'QUOTE_ROUTE_UNSUPPORTED'
  | 'QUOTE_EXPIRED';

/** SUCCEEDED, explicit REJECTED, NOT_SENT (unsupported or circuit open: no request left) or UNKNOWN. */
export type CreateOutcome =
  | { kind: 'SUCCEEDED'; waybill_code: string }
  | { kind: 'REJECTED' | 'NOT_SENT'; failure_code: FailureCode }
  | { kind: 'OUTCOME_UNKNOWN' };

/**
 * FOUND by client reference, verified NOT_FOUND, UNSUPPORTED (the account can never answer this
 * lookup, so waiting proves nothing: FEAT-CAR-10 D10) or UNKNOWN (timeout, error, transient).
 */
export type LookupOutcome =
  | { kind: 'FOUND'; waybill_code: string }
  | { kind: 'NOT_FOUND' }
  | { kind: 'UNSUPPORTED' }
  | { kind: 'UNKNOWN' };

export interface CarrierCreateGateway {
  /** Set by adapters bound to one environment. Checked before claiming the draft. */
  readonly environment?: string;
  /** A live gateway serving multiple carriers resolves each connector's configured origin. */
  environmentFor?(carrier_code: string): string;
  /** True only when a create adapter with confirmed capability evidence exists for the carrier. */
  supportsCreate(carrier_code: string): boolean;
  configurationIssue?(carrier_code: string): string | undefined;
  supportsLookup(carrier_code: string): boolean;
  create(request: CarrierCreateRequest): Promise<unknown>;
  lookup(request: CarrierLookupRequest): Promise<unknown>;
}

/**
 * The binding until carrier create adapters ship (D6): no carrier is wired, so every create is
 * refused before any state changes with CARRIER_UNSUPPORTED (partner confirmation required). It
 * never invents a waybill.
 */
export class UnconfirmedCarrierGateway implements CarrierCreateGateway {
  supportsCreate(): boolean {
    return false;
  }
  supportsLookup(): boolean {
    return false;
  }
  create(): Promise<unknown> {
    return Promise.resolve({ kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' });
  }
  lookup(): Promise<unknown> {
    return Promise.resolve({ kind: 'UNKNOWN' });
  }
}

export const WAYBILL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FAILURES: readonly string[] = [
  'CARRIER_REJECTED',
  'CARRIER_AUTH_REQUIRED',
  'CARRIER_UNSUPPORTED',
  'CARRIER_UNAVAILABLE',
];
/** Bounded wait for one carrier call; past it the outcome is unknown, never assumed. */
export const CARRIER_DEADLINE_MS = 20_000;

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Reads an adapter's answer once into a new frozen outcome. A success without a well-formed waybill
 * may still have created the order, so it is UNKNOWN; so is anything unrecognised.
 */
export function normalizeCreate(raw: unknown): CreateOutcome {
  const kind = field(raw, 'kind');
  const waybill = field(raw, 'waybill_code');
  const failure = field(raw, 'failure_code');
  if (kind === 'SUCCEEDED' && typeof waybill === 'string' && WAYBILL.test(waybill))
    return Object.freeze({ kind, waybill_code: waybill });
  if (kind === 'NOT_SENT' && (failure === 'QUOTE_ROUTE_UNSUPPORTED' || failure === 'QUOTE_EXPIRED'))
    return Object.freeze({ kind, failure_code: failure });
  if (kind === 'NOT_SENT' && typeof failure === 'string' && FAILURES.includes(failure))
    return Object.freeze({ kind, failure_code: failure as FailureCode });
  // A rejection is an explicit carrier answer; an unrecognised code is still a rejection.
  if (kind === 'REJECTED') {
    const code =
      typeof failure === 'string' && FAILURES.includes(failure) ? failure : 'CARRIER_REJECTED';
    return Object.freeze({ kind, failure_code: code as FailureCode });
  }
  return Object.freeze({ kind: 'OUTCOME_UNKNOWN' });
}

export function normalizeLookup(raw: unknown): LookupOutcome {
  const kind = field(raw, 'kind');
  const waybill = field(raw, 'waybill_code');
  if (kind === 'FOUND' && typeof waybill === 'string' && WAYBILL.test(waybill))
    return Object.freeze({ kind, waybill_code: waybill });
  if (kind === 'NOT_FOUND' || kind === 'UNSUPPORTED') return Object.freeze({ kind });
  return Object.freeze({ kind: 'UNKNOWN' });
}

/**
 * Runs one carrier call with a deadline. A throw, a rejection or the deadline all resolve to
 * `fallback` (the unknown outcome); the timer is cleared either way.
 */
export async function withDeadline<T>(
  call: () => Promise<unknown>,
  normalize: (raw: unknown) => T,
  fallback: T,
  ms = CARRIER_DEADLINE_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    const answered = Promise.resolve()
      .then(call)
      .then(normalize)
      .catch(() => fallback);
    return await Promise.race([answered, expired]);
  } finally {
    clearTimeout(timer);
  }
}
