import type { CarrierCodeEnum } from '@prisma/client';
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

export interface CarrierQuoteOption {
  service_code: string;
  total_fee_vnd: number;
  expires_at: string | null;
  /** Optional: an adapter that states no SLA leaves it out or null (FEAT-SEL-01 D2). */
  sla_days?: SlaDays | null;
}

/** An option as the fan-out answers it: copied field by field, SLA always present. */
export type QuotedOption = Required<CarrierQuoteOption>;

/** What a carrier adapter may answer. Transport failures and timeouts are thrown or aborted. */
export type CarrierQuoteOutcome =
  | { kind: 'QUOTED'; options: CarrierQuoteOption[] }
  | { kind: 'UNSUPPORTED'; reason_code: string }
  | { kind: 'ACCOUNT_ACTION_REQUIRED'; reason_code: string };

/**
 * One canonical getQuotes call per account (CARRIER-ADAPTER.md). Implementations must stop work
 * when `signal` aborts; the fan-out does not wait for them either way.
 */
export interface CarrierQuoteClient {
  quote(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    signal: AbortSignal
  ): Promise<CarrierQuoteOutcome>;
}

export const CARRIER_QUOTE_CLIENT = Symbol('CARRIER_QUOTE_CLIENT');

/** Thrown by the default client: no carrier adapter is deployed yet, so nothing is invented. */
export class AdapterUnavailableError extends Error {
  constructor() {
    super('ADAPTER_UNAVAILABLE');
  }
}

/** D4: the production binding until real adapters land answers UNKNOWN_ERROR, never a price. */
export class UnconfiguredCarrierQuoteClient implements CarrierQuoteClient {
  quote(): Promise<CarrierQuoteOutcome> {
    return Promise.reject(new AdapterUnavailableError());
  }
}
