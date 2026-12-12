import { GHN_QUOTE_PATH, type GhnClient } from '../ghn/ghn-client';
import type { QuoteAccount } from '../quotes/carrier-quote-client';
import { readFee, readLeadtime } from '../quotes/ghn-quote-answer';
import { routeEnd } from '../quotes/ghn-quote-client';
import type { QuoteAddress, QuotePickupSource } from '../quotes/quote-address';
import type { LiveQuoteRequest } from '../quotes/quote-input';
import type { QuoteCaptureClient, QuoteCaptureOutcome } from './quote-capture-client';

const unsupported = (reason_code: string) => ({ kind: 'UNSUPPORTED', reason_code }) as const;

export class GhnQuoteCapture implements QuoteCaptureClient {
  constructor(
    private readonly client: GhnClient,
    private readonly addresses: (
      a: QuoteAccount,
      r: LiveQuoteRequest,
      pickupSource?: QuotePickupSource
    ) => Promise<QuoteAddress | undefined>
  ) {}

  async capture(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    service_code: string,
    signal: AbortSignal,
    pickupSource?: QuotePickupSource
  ): Promise<QuoteCaptureOutcome> {
    signal.throwIfAborted();
    if (account.carrier_code !== 'GHN') return unsupported('CAPTURE_NOT_IMPLEMENTED');
    if (account.environment !== this.client.environment) return unsupported('CARRIER_UNSUPPORTED');
    const id = /^GHN_([1-9]\d*)$/.exec(service_code)?.[1];
    if (!id || !Number.isSafeInteger(Number(id))) return unsupported('SERVICE_UNSUPPORTED');
    const address = await this.addresses(account, request, pickupSource);
    signal.throwIfAborted();
    if (!address || ('refusal' in address && address.refusal.availability !== 'UNSUPPORTED'))
      throw new Error('MAPPING_UNAVAILABLE');
    if ('refusal' in address)
      return unsupported(address.refusal.reason_code ?? 'ADDRESS_FORMAT_UNSUPPORTED');
    const { origin, destination, ghnAddressV2, ghnPickup } = address.ids;
    const from = routeEnd('from', origin, ghnAddressV2?.origin);
    const to = routeEnd('to', destination, ghnAddressV2?.destination);
    if (!from || !to) return unsupported('ADDRESS_FORMAT_UNSUPPORTED');
    const target = {
      ...account,
      environment: this.client.environment,
      carrier_account_id: account.id,
    };
    const route = { ...from.fee, ...to.fee, service_id: Number(id) };
    const p = request.parcel;
    const fee = await this.client.call(
      target,
      GHN_QUOTE_PATH.fee,
      {
        ...route,
        weight: p.weight_gram,
        length: p.length_cm ?? undefined,
        width: p.width_cm ?? undefined,
        height: p.height_cm ?? undefined,
        insurance_value: p.declared_value_vnd,
        cod_value: request.cod_amount_vnd,
        coupon: null,
      },
      false,
      signal
    );
    signal.throwIfAborted();
    if (fee.kind === 'REJECTED') {
      if (fee.failure_code === 'CARRIER_AUTH_REQUIRED')
        return {
          kind: 'ACCOUNT_ACTION_REQUIRED',
          reason_code: fee.failure_code,
          message: fee.refusal_message,
        };
      return { ...unsupported(fee.failure_code), message: fee.refusal_message };
    }
    if (fee.kind === 'NOT_SENT' && fee.failure_code === 'CARRIER_UNSUPPORTED')
      return unsupported(fee.failure_code);
    if (fee.kind !== 'OK' || !fee.exchange) throw new Error('CARRIER_UNAVAILABLE');
    const price = readFee(fee.data);
    const lead =
      origin.district && destination.district
        ? await this.client.call(
            target,
            GHN_QUOTE_PATH.leadtime,
            route,
            false,
            AbortSignal.any([signal, AbortSignal.timeout(500)])
          )
        : null;
    signal.throwIfAborted();
    const eta = lead?.kind === 'OK' && lead.exchange ? readLeadtime(lead.data) : null;
    return {
      kind: 'QUOTED',
      exchange: { ...fee.exchange, adapter_version: 'ghn-fee-v1' },
      option: { service_code, ...price, estimated_delivery_at: eta },
      pickup_address: ghnPickup,
      ...(lead?.kind === 'OK' &&
        lead.exchange && { leadtime: { ...lead.exchange, adapter_version: 'ghn-leadtime-v1' } }),
    };
  }
}
