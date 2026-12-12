import type { JtClient } from '../jt/jt-client';
import { JT_FEE_PATH, JT_QUOTE_GOODS, JT_QUOTE_PRODUCT, readJtFeeTotal } from '../jt/jt-quote-fee';
import {
  AdapterUnavailableError,
  type CarrierQuoteClient,
  type CarrierQuoteOutcome,
  InvalidCarrierQuoteResponseError,
  type QuoteAccount,
} from './carrier-quote-client';
import type { QuoteAddressIds } from './quote-address';
import type { LiveQuoteRequest } from './quote-input';
import { MAX_QUOTE_FEE_VND } from './quote-options';

export type CanQuoteJt = (account: QuoteAccount) => Promise<boolean>;

const SERVICE = 'JT_EXPRESS';
const unsupported = (reason_code: string) => ({ kind: 'UNSUPPORTED', reason_code }) as const;

function validIdentifier(value: string) {
  return value.trim().length > 0 && value.length <= 40 && !/\p{Cc}/u.test(value);
}

function routeEnd(address: QuoteAddressIds['origin']) {
  const { province, district, ward } = address;
  if (!validIdentifier(province) || !ward || !validIdentifier(ward)) return null;
  if (district !== null && !validIdentifier(district)) return null;
  return { prov: province, ...(district !== null && { city: district }), area: ward };
}

export class JtQuoteClient implements CarrierQuoteClient {
  constructor(
    private readonly transport: Pick<JtClient, 'call' | 'configured' | 'environment'>,
    private readonly canQuote: CanQuoteJt
  ) {}

  async quote(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    signal: AbortSignal,
    address: QuoteAddressIds
  ): Promise<CarrierQuoteOutcome> {
    signal.throwIfAborted();
    if (!this.transport.configured || this.transport.environment !== 'sandbox') {
      throw new AdapterUnavailableError();
    }
    if (account.carrier_code !== 'JT' || account.environment !== this.transport.environment) {
      return unsupported('CARRIER_UNSUPPORTED');
    }
    if (request.service_codes && !request.service_codes.includes(SERVICE)) {
      return unsupported('NO_MATCHING_SERVICE');
    }
    const sender = routeEnd(address.origin);
    const receiver = routeEnd(address.destination);
    if (!sender || !receiver) return unsupported('ADDRESS_FORMAT_UNSUPPORTED');
    const parcel = request.parcel;
    if (
      parcel.declared_value_vnd > 30_000_000 ||
      (parcel.length_cm ?? 0) > 320 ||
      (parcel.width_cm ?? 0) > 100 ||
      (parcel.height_cm ?? 0) > 180
    ) {
      return unsupported('PARCEL_FORMAT_UNSUPPORTED');
    }
    if (!(await this.canQuote(account))) throw new AdapterUnavailableError();
    signal.throwIfAborted();
    const result = await this.transport.call(
      {
        carrier_code: account.carrier_code,
        environment: account.environment,
        merchant_id: account.merchant_id,
        carrier_account_id: account.id,
      },
      JT_FEE_PATH,
      {
        selfAddress: 1,
        sender,
        receiver,
        weight: parcel.weight_gram / 1000,
        goodsType: JT_QUOTE_GOODS,
        productType: JT_QUOTE_PRODUCT,
        goodsValue: parcel.declared_value_vnd,
        isInsured: parcel.declared_value_vnd > 0 ? 1 : 0,
        codMoney: String(request.cod_amount_vnd),
        length: parcel.length_cm === null ? undefined : String(parcel.length_cm),
        width: parcel.width_cm === null ? undefined : String(parcel.width_cm),
        height: parcel.height_cm === null ? undefined : String(parcel.height_cm),
      },
      signal
    );
    signal.throwIfAborted();
    const details = 'refusal_message' in result ? { refusal_message: result.refusal_message } : {};
    if (result.kind === 'REJECTED') {
      return { kind: 'ACCOUNT_ACTION_REQUIRED', reason_code: 'CARRIER_AUTH_REQUIRED', ...details };
    }
    if (details.refusal_message)
      return { kind: 'UNKNOWN_ERROR', reason_code: 'PROVIDER_ERROR', ...details };
    if (result.kind !== 'OK') throw new Error('PROVIDER_ERROR');
    const total = readJtFeeTotal(result.data);
    if (total === null || total > MAX_QUOTE_FEE_VND) {
      throw new InvalidCarrierQuoteResponseError();
    }
    // The fee contract supplies a total but no guaranteed SLA, expiry or VAT treatment.
    return {
      kind: 'QUOTED',
      options: [{ service_code: SERVICE, total_fee_vnd: total, expires_at: null, sla_days: null }],
    };
  }
}
