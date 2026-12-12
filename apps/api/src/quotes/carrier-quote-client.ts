import type { CarrierCodeEnum } from '@prisma/client';
import type { NormalizedQuoteOption } from '@shipde/contracts';
import type { QuoteAddressIds } from './quote-address';
import type { LiveQuoteRequest } from './quote-input';

/** The account a live quote is asked of. Credentials stay with the adapter (FEAT-CAR-02 vault). */
export interface QuoteAccount {
  id: string;
  merchant_id: string;
  carrier_code: CarrierCodeEnum;
  environment: string | null;
}

/** Delivery promise in whole days, the FEAT-QTE-02 `sla_days` wire shape. */
export interface SlaDays {
  min_days: number;
  max_days: number;
}

/** One fee line on the FEAT-QTE-02 D2 adapter seam: FEAT-CAR-01 catalog code and integer VND. */
export interface CarrierQuoteFeeLine {
  code: string;
  amount_vnd: number;
}

/** Carrier pickup window on the FEAT-QTE-02 D2 adapter seam (RFC 3339 timestamps). */
export interface PickupWindow {
  start_at: string;
  end_at: string;
}

/**
 * One option answered by a carrier adapter.
 *
 * Adapters supply FEAT-QTE-02 D2 fields (`fees`, and optionally `vat_included`,
 * `estimated_delivery_at`, `pickup_window`) only when known. Legacy partial options omit D2 fields
 * and keep the published QTE-01/SEL-01 shape (`service_code`, `total_fee_vnd`, `expires_at`,
 * optional `sla_days`) without inventing breakdown values.
 */
export interface CarrierQuoteOption {
  service_code: string;
  total_fee_vnd: number;
  /** Optional when `fees` is supplied (D7 platform policy); required (`string | null`) on legacy options. */
  expires_at?: string | null;
  /** Optional: an adapter that states no SLA leaves it out or null (FEAT-SEL-01 D2). */
  sla_days?: SlaDays | null;
  /** Optional FEAT-QTE-02 D2 fee lines; present only when the provider seam supplies a breakdown. */
  fees?: CarrierQuoteFeeLine[];
  vat_included?: boolean;
  estimated_delivery_at?: string | null;
  pickup_window?: PickupWindow | null;
}

/**
 * An option as the fan-out answers it: preserves the QTE-01/SEL-01 wire fields and attaches the
 * FEAT-QTE-02 `normalized` breakdown when the adapter supplied D2 data.
 */
export interface QuotedOption {
  service_code: string;
  total_fee_vnd: number;
  expires_at: string | null;
  sla_days: SlaDays | null;
  normalized?: NormalizedQuoteOption;
}

/** What a carrier adapter may answer. Transport failures and timeouts are thrown or aborted. */
export type CarrierQuoteOutcome =
  | {
      kind: 'QUOTED';
      options: CarrierQuoteOption[];
      single_service_detail?: { delivery: boolean; fees: CarrierQuoteFeeLine[] };
    }
  | {
      kind: 'UNSUPPORTED' | 'ACCOUNT_ACTION_REQUIRED';
      reason_code: string;
      refusal_message?: string;
    }
  | { kind: 'UNKNOWN_ERROR'; reason_code: 'PROVIDER_ERROR'; refusal_message?: string };

/**
 * One canonical getQuotes call per account (CARRIER-ADAPTER.md). Implementations must stop work
 * when `signal` aborts; the fan-out does not wait for them either way. `address` holds the
 * carrier's own identifiers for both ends, resolved before the call (FEAT-ADR-02 D10); an adapter
 * sends those, never the canonical codes in `request`.
 */
export interface CarrierQuoteClient {
  quote(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    signal: AbortSignal,
    address: QuoteAddressIds
  ): Promise<CarrierQuoteOutcome>;
}

export const CARRIER_QUOTE_CLIENT = Symbol('CARRIER_QUOTE_CLIENT');

/** Thrown by the default client: no carrier adapter is deployed yet, so nothing is invented. */
export class AdapterUnavailableError extends Error {
  constructor() {
    super('ADAPTER_UNAVAILABLE');
  }
}

/** A provider replied, but its quote could not be represented without changing its meaning. */
export class InvalidCarrierQuoteResponseError extends Error {
  constructor() {
    super('INVALID_RESPONSE');
  }
}

/** D4: a mode or carrier without a live adapter never invents a price. */
export class UnconfiguredCarrierQuoteClient implements CarrierQuoteClient {
  quote(): Promise<CarrierQuoteOutcome> {
    return Promise.reject(new AdapterUnavailableError());
  }
}
