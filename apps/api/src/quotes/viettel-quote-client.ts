import { refusalDetails } from './quote-refusal';
import { record } from '../ghn/ghn-client';
import { type ViettelPostClient, viettelId } from '../viettel-post/viettel-client';
import {
  type CarrierQuoteClient,
  type CarrierQuoteOutcome,
  InvalidCarrierQuoteResponseError,
  type QuoteAccount,
} from './carrier-quote-client';
import type { QuoteAddressIds } from './quote-address';
import type { LiveQuoteRequest } from './quote-input';
import { MAX_QUOTE_FEE_VND, MAX_QUOTE_OPTIONS, OPTION_SERVICE_CODE } from './quote-options';

const unsupported = (reason_code: string) => ({ kind: 'UNSUPPORTED', reason_code }) as const;
const authRequired = {
  kind: 'ACCOUNT_ACTION_REQUIRED',
  reason_code: 'CARRIER_AUTH_REQUIRED',
} as const;
const providerRefusal = (message: unknown) =>
  ({
    kind: 'UNKNOWN_ERROR',
    reason_code: 'PROVIDER_ERROR',
    ...refusalDetails(message),
  }) as const;
const BATCH_SIZE = 4;

function routeEnd(prefix: 'SENDER' | 'RECEIVER', address: QuoteAddressIds['origin']) {
  const province = viettelId(address.province);
  const ward = viettelId(address.ward);
  if (!province || !ward || address.district !== null) return null;
  return {
    [prefix + '_PROVINCE']: province,
    [prefix + '_DISTRICT']: null,
    [prefix + '_WARD']: ward,
  };
}

export class ViettelQuoteClient implements CarrierQuoteClient {
  constructor(
    private readonly transport: Pick<ViettelPostClient, 'quoteSession' | 'environment'>
  ) {}

  async quote(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    signal: AbortSignal,
    address: QuoteAddressIds
  ): Promise<CarrierQuoteOutcome> {
    signal.throwIfAborted();
    if (
      account.carrier_code !== 'VIETTEL_POST' ||
      account.environment !== 'sandbox' ||
      account.environment !== this.transport.environment
    )
      return unsupported('CARRIER_UNSUPPORTED');

    // The quote address gate already resolved both ends against the effective carrier mapping.
    const origin = routeEnd('SENDER', address.origin);
    const destination = routeEnd('RECEIVER', address.destination);
    if (!origin || !destination) return unsupported('ADDRESS_FORMAT_UNSUPPORTED');

    const local = new AbortController();
    const active = AbortSignal.any([signal, local.signal]);
    try {
      const send = await this.transport.quoteSession(
        {
          merchant_id: account.merchant_id,
          carrier_account_id: account.id,
          carrier_code: account.carrier_code,
          environment: account.environment,
        },
        active
      );
      active.throwIfAborted();
      if (!send) throw new Error('PROVIDER_ERROR');
      const parcel = {
        ...origin,
        ...destination,
        PRODUCT_TYPE: 'HH',
        PRODUCT_WEIGHT: request.parcel.weight_gram,
        PRODUCT_LENGTH: request.parcel.length_cm ?? undefined,
        PRODUCT_WIDTH: request.parcel.width_cm ?? undefined,
        PRODUCT_HEIGHT: request.parcel.height_cm ?? undefined,
        PRODUCT_PRICE: request.parcel.declared_value_vnd,
        MONEY_COLLECTION: request.cod_amount_vnd,
      };
      const list = await send('order/getPriceAll', { ...parcel, TYPE: 1 });
      if (list.kind === 'REFUSED') return providerRefusal(list.message);
      if (list.kind === 'AUTH') return { ...authRequired, ...refusalDetails(list.refusal_message) };
      if (list.kind === 'INVALID') throw new InvalidCarrierQuoteResponseError();
      if (list.kind !== 'OK') throw new Error('PROVIDER_ERROR');
      if (!Array.isArray(list.data) || list.data.length > MAX_QUOTE_OPTIONS)
        throw new InvalidCarrierQuoteResponseError();
      if (!list.data.length) return unsupported('ROUTE_NOT_SERVED');

      const seen = new Set<string>();
      const services = list.data.map((row) => {
        const code: unknown = record(row).MA_DV_CHINH;
        if (typeof code !== 'string' || !OPTION_SERVICE_CODE.test('VTP_' + code) || !code)
          throw new InvalidCarrierQuoteResponseError();
        const service_code = 'VTP_' + code;
        if (seen.has(service_code.toUpperCase())) throw new InvalidCarrierQuoteResponseError();
        seen.add(service_code.toUpperCase());
        return { code, service_code };
      });
      const selected = services.filter(
        ({ service_code }) => !request.service_codes || request.service_codes.includes(service_code)
      );
      const options = [];
      for (let i = 0; i < selected.length; i += BATCH_SIZE) {
        const results = await Promise.all(
          selected.slice(i, i + BATCH_SIZE).map(async (service) => {
            const price = await send('order/getPrice', {
              ...parcel,
              NATIONAL_TYPE: 1,
              ORDER_SERVICE: service.code,
              ORDER_SERVICE_ADD: '',
            });
            if (price.kind === 'REFUSED') return providerRefusal(price.message);
            if (price.kind === 'AUTH')
              return { ...authRequired, ...refusalDetails(price.refusal_message) };
            if (price.kind === 'INVALID') throw new InvalidCarrierQuoteResponseError();
            if (price.kind !== 'OK') throw new Error('PROVIDER_ERROR');
            const total: unknown = record(price.data).MONEY_TOTAL;
            if (
              typeof total !== 'number' ||
              !Number.isSafeInteger(total) ||
              total < 0 ||
              total > MAX_QUOTE_FEE_VND
            )
              throw new InvalidCarrierQuoteResponseError();
            // getPriceAll's GIA_CUOC excludes surcharges. getPrice supplies the payable total.
            // Use the existing partial option: do not guess component/VAT/SLA semantics or expiry.
            return { service_code: service.service_code, total_fee_vnd: total, expires_at: null };
          })
        );
        for (const option of results) {
          if ('kind' in option) return option;
          options.push(option);
        }
      }
      active.throwIfAborted();
      return { kind: 'QUOTED', options };
    } catch (error) {
      active.throwIfAborted();
      if (error instanceof InvalidCarrierQuoteResponseError) throw error;
      throw new Error('PROVIDER_ERROR');
    } finally {
      local.abort();
    }
  }
}
