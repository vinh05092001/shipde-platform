/**
 * FEAT-SHP-05 carrier port for updating a created shipment (CARRIER-ADAPTER `updateShipment`).
 * Inputs are plain frozen data; an adapter's answer is normalised here once, before the domain
 * trusts it.
 */
import { FEE_PAYERS } from '../orders/order-input';
import type { DraftContent } from '../shipment-drafts/shipment-draft-input';
import type { FailureCode } from '../shipment-create/carrier-create-gateway';

export const CARRIER_UPDATE_GATEWAY = Symbol('CARRIER_UPDATE_GATEWAY');

export type CarrierUpdateRequest = DraftContent & {
  merchant_id: string;
  carrier_account_id: string;
  carrier_code: string;
  environment: string;
  waybill_code: string;
  client_reference: string;
  /** Names of the fields this update changes; the full new content travels alongside. */
  changed_fields: readonly string[];
};

/**
 * SUCCEEDED (with the carrier's recomputed total fee when it returned one), an explicit REJECTED,
 * NOT_SENT (no request left the adapter) or UNKNOWN.
 */
export type UpdateOutcome =
  | { kind: 'SUCCEEDED'; fee_vnd: number | null }
  | { kind: 'REJECTED' | 'NOT_SENT'; failure_code: FailureCode }
  | { kind: 'OUTCOME_UNKNOWN' };

/** A2 D10: what the carrier is asked to read back for one waybill. */
export type CarrierUpdateLookupRequest = Pick<
  CarrierUpdateRequest,
  | 'merchant_id'
  | 'carrier_account_id'
  | 'carrier_code'
  | 'environment'
  | 'waybill_code'
  | 'client_reference'
>;

/** FOUND with reported fields and fee, UNSUPPORTED for a refused lookup, or UNKNOWN. */
export type UpdateLookupOutcome =
  | { kind: 'FOUND'; content: Partial<DraftContent>; fee_vnd: number | null }
  | { kind: 'UNSUPPORTED' }
  | { kind: 'UNKNOWN' };

export interface CarrierUpdateGateway {
  /** True only when an update adapter with confirmed capability evidence exists for the carrier. */
  supportsUpdate(carrier_code: string): boolean;
  update(request: CarrierUpdateRequest): Promise<unknown>;
  /** True only when the carrier's current parcel content can be read back (A2 D10). */
  supportsLookup(carrier_code: string): boolean;
  lookup(request: CarrierUpdateLookupRequest): Promise<unknown>;
}

/** The binding until carrier update adapters ship (D6): every update is refused before any write. */
export class UnconfirmedCarrierUpdateGateway implements CarrierUpdateGateway {
  supportsUpdate(): boolean {
    return false;
  }
  update(): Promise<unknown> {
    return Promise.resolve({ kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' });
  }
  supportsLookup(): boolean {
    return false;
  }
  lookup(): Promise<unknown> {
    return Promise.resolve({ kind: 'UNKNOWN' });
  }
}

const FAILURES: readonly string[] = [
  'CARRIER_REJECTED',
  'CARRIER_AUTH_REQUIRED',
  'CARRIER_UNSUPPORTED',
  'CARRIER_UNAVAILABLE',
];

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

const money = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Whether one reported field has the draft's type; a dimension or the note may be null. */
function wellTyped(name: keyof DraftContent, value: unknown): boolean {
  if (name === 'fee_payer') return (FEE_PAYERS as readonly unknown[]).includes(value);
  if (name === 'note') return value === null || typeof value === 'string';
  if (name === 'length_cm' || name === 'width_cm' || name === 'height_cm')
    return value === null || money(value);
  return money(value);
}

const CONTENT: readonly (keyof DraftContent)[] = [
  'weight_gram',
  'length_cm',
  'width_cm',
  'height_cm',
  'declared_value_vnd',
  'cod_vnd',
  'fee_payer',
  'note',
];

/**
 * A2 D10: reads a lookup answer once into a new frozen outcome. A field the carrier did not report
 * is absent; a reported field of the wrong type makes the whole answer UNKNOWN, so a malformed
 * reading never settles an update. A fee is kept only as safe integer VND.
 */
export function normalizeUpdateLookup(raw: unknown): UpdateLookupOutcome {
  const kind = field(raw, 'kind');
  if (kind === 'UNSUPPORTED') return Object.freeze({ kind });
  const reported = field(raw, 'content');
  if (kind !== 'FOUND' || !reported || typeof reported !== 'object')
    return Object.freeze({ kind: 'UNKNOWN' });
  const content: Record<string, unknown> = {};
  for (const name of CONTENT) {
    if (!Object.hasOwn(reported, name)) continue;
    const value = field(reported, name);
    if (!wellTyped(name, value)) return Object.freeze({ kind: 'UNKNOWN' });
    content[name] = value;
  }
  const fee = field(raw, 'fee_vnd');
  return Object.freeze({
    kind: 'FOUND',
    content: Object.freeze(content) as Partial<DraftContent>,
    fee_vnd: money(fee) ? fee : null,
  });
}

/**
 * Reads an adapter's answer once into a new frozen outcome. A fee is kept only as integer VND in
 * the safe range; any other fee value is dropped (null), so the shipment is marked for requote
 * instead of trusting it. Anything unrecognised is UNKNOWN: the carrier may have applied it.
 */
export function normalizeUpdate(raw: unknown): UpdateOutcome {
  const kind = field(raw, 'kind');
  const failure = field(raw, 'failure_code');
  if (kind === 'SUCCEEDED') {
    const fee = field(raw, 'fee_vnd');
    const fee_vnd = typeof fee === 'number' && Number.isSafeInteger(fee) && fee >= 0 ? fee : null;
    return Object.freeze({ kind, fee_vnd });
  }
  if (kind === 'NOT_SENT' && typeof failure === 'string' && FAILURES.includes(failure))
    return Object.freeze({ kind, failure_code: failure as FailureCode });
  if (kind === 'REJECTED') {
    const code =
      typeof failure === 'string' && FAILURES.includes(failure) ? failure : 'CARRIER_REJECTED';
    return Object.freeze({ kind, failure_code: code as FailureCode });
  }
  return Object.freeze({ kind: 'OUTCOME_UNKNOWN' });
}
