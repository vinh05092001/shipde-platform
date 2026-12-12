import { AdapterUnavailableError, type QuoteAccount } from '../quotes/carrier-quote-client';
import type { GhnPickupAddress } from '../ghn/ghn-quoted-pickup';
import type { QuotePickupSource } from '../quotes/quote-address';
import type { LiveQuoteRequest } from '../quotes/quote-input';

/** The exact carrier exchange an adapter observed for one quote call (A1 D4). */
export interface QuoteCaptureExchange {
  request_body: string;
  response_body: string;
  adapter_version: string;
  received_at_ms: number;
}

/**
 * What an adapter answers when the shop chooses one service of one account (D12). `option` is the
 * FEAT-QTE-02 D2 shape and stays untrusted: the snapshot store re-checks and normalizes it.
 */
export type QuoteCaptureOutcome =
  | {
      kind: 'QUOTED';
      exchange: QuoteCaptureExchange;
      option: unknown;
      leadtime?: QuoteCaptureExchange;
      pickup_address?: GhnPickupAddress;
    }
  | { kind: 'UNSUPPORTED' | 'ACCOUNT_ACTION_REQUIRED'; reason_code: string; message?: string };

/**
 * One getQuotes call for the chosen account and service, keeping the exchange (CARRIER-ADAPTER.md).
 * Implementations must stop work when `signal` aborts; the caller does not wait for them.
 */
export interface QuoteCaptureClient {
  capture(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    serviceCode: string,
    signal: AbortSignal,
    pickupSource?: QuotePickupSource
  ): Promise<QuoteCaptureOutcome>;
}

export const QUOTE_CAPTURE_CLIENT = Symbol('QUOTE_CAPTURE_CLIENT');
export const CAPTURE_TIMEOUT_MS = Symbol('CAPTURE_TIMEOUT_MS');

/** Used when live carrier transport or its credential vault is unavailable. */
export class UnconfiguredQuoteCaptureClient implements QuoteCaptureClient {
  capture(): Promise<QuoteCaptureOutcome> {
    return Promise.reject(new AdapterUnavailableError());
  }
}
