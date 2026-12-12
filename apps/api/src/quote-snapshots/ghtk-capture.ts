import { record } from '../ghn/ghn-client';
import type { GhtkClient } from '../ghtk/ghtk-client';
import { AdapterUnavailableError, type QuoteAccount } from '../quotes/carrier-quote-client';
import { ghtkFeeQuery, readGhtkPrice } from '../quotes/ghtk-quote-client';
import type { QuoteAddress } from '../quotes/quote-address';
import type { LiveQuoteRequest } from '../quotes/quote-input';
import { quoteRefusalMessage } from '../quotes/quote-refusal';
import type { QuoteCaptureClient, QuoteCaptureOutcome } from './quote-capture-client';

const unsupported = (reason_code: string, message?: string): QuoteCaptureOutcome => ({
  kind: 'UNSUPPORTED',
  reason_code,
  ...(message && { message }),
});
const accountAction = (message?: string): QuoteCaptureOutcome => ({
  kind: 'ACCOUNT_ACTION_REQUIRED',
  reason_code: 'CARRIER_AUTH_REQUIRED',
  ...(message && { message }),
});

export class GhtkQuoteCapture implements QuoteCaptureClient {
  constructor(
    private readonly client: GhtkClient,
    private readonly addresses: (
      a: QuoteAccount,
      r: LiveQuoteRequest
    ) => Promise<QuoteAddress | undefined>
  ) {}

  async capture(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    service_code: string,
    signal: AbortSignal
  ): Promise<QuoteCaptureOutcome> {
    signal.throwIfAborted();
    if (account.carrier_code !== 'GHTK') return unsupported('CAPTURE_NOT_IMPLEMENTED');
    if (!account.environment || !this.client.canProbe(account.environment))
      throw new AdapterUnavailableError();

    // STANDARD is the existing live quote's provider-default bucket, not an alias for road/fly.
    const transport =
      service_code === 'GHTK_ROAD' ? 'road' : service_code === 'GHTK_FLY' ? 'fly' : null;
    if (!transport && service_code !== 'GHTK_STANDARD') return unsupported('SERVICE_UNSUPPORTED');

    const address = await this.addresses(account, request);
    signal.throwIfAborted();
    if (!address || ('refusal' in address && address.refusal.availability !== 'UNSUPPORTED'))
      throw new AdapterUnavailableError();
    if ('refusal' in address)
      return unsupported(address.refusal.reason_code ?? 'ADDRESS_FORMAT_UNSUPPORTED');
    const query = ghtkFeeQuery(request, address.ids);
    if (!query) return unsupported('ADDRESS_FORMAT_UNSUPPORTED');
    if (transport) query.set('transport', transport);

    const reply = await this.client.quoteFee(
      {
        merchant_id: account.merchant_id,
        carrier_account_id: account.id,
        carrier_code: account.carrier_code,
        environment: account.environment,
      },
      query,
      signal,
      true
    );
    signal.throwIfAborted();
    const safe = (message: unknown) =>
      quoteRefusalMessage(message, [request.origin.street_line, request.destination.street_line]);

    if (reply.kind === 'REJECTED' && reply.failure_code === 'CARRIER_AUTH_REQUIRED')
      return accountAction(safe('refusal_message' in reply ? reply.refusal_message : undefined));
    if (reply.kind === 'NOT_SENT' && reply.failure_code === 'CARRIER_UNSUPPORTED')
      return { kind: 'ACCOUNT_ACTION_REQUIRED', reason_code: 'PARTNER_CONFIRMATION_REQUIRED' };
    if (reply.kind !== 'JSON') throw new AdapterUnavailableError();

    const message = safe(reply.envelope.message);
    const fee = record(reply.envelope.fee);
    // A definitive non-delivery answer never yields a price, even if it contains numbers.
    if (fee.delivery === false) return unsupported('ROUTE_NOT_SERVED', safe(fee.reason) ?? message);
    if (reply.status !== 200 || reply.envelope.success !== true || !reply.exchange)
      throw new AdapterUnavailableError();

    return {
      kind: 'QUOTED',
      exchange: { ...reply.exchange, adapter_version: 'ghtk-fee-v1' },
      option: { service_code, ...readGhtkPrice(fee), estimated_delivery_at: null },
    };
  }
}
