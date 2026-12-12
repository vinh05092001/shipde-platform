import { ghtkAddress } from '../ghtk/ghtk-address';
import type { GhtkClient } from '../ghtk/ghtk-client';
import { record } from '../ghn/ghn-client';
import {
  AdapterUnavailableError,
  type CarrierQuoteClient,
  type CarrierQuoteOutcome,
  InvalidCarrierQuoteResponseError,
  type QuoteAccount,
} from './carrier-quote-client';
import type { QuoteAddressIds } from './quote-address';
import type { LiveQuoteRequest } from './quote-input';
import { refusalDetails } from './quote-refusal';
import { MAX_QUOTE_FEE_VND } from './quote-options';

const providerError = () => new Error('PROVIDER_ERROR');

function vnd(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_QUOTE_FEE_VND
  );
}

export function ghtkFeeQuery(request: LiveQuoteRequest, address: QuoteAddressIds) {
  const from = ghtkAddress(address.origin);
  const to = ghtkAddress(address.destination);
  if (!from || !to) return null;
  const query = new URLSearchParams({
    pick_province: from.province,
    pick_ward: from.ward,
    province: to.province,
    ward: to.ward,
    weight: String(request.parcel.weight_gram),
    value: String(request.parcel.declared_value_vnd),
  });
  if (from.district) query.set('pick_district', from.district);
  if (to.district) query.set('district', to.district);
  if (request.origin.street_line) query.set('pick_address', request.origin.street_line);
  if (request.destination.street_line) query.set('address', request.destination.street_line);
  return query;
}

export function readGhtkPrice(fee: Record<string, unknown>) {
  if (
    fee.delivery !== true ||
    !vnd(fee.fee) ||
    !vnd(fee.insurance_fee) ||
    fee.fee + fee.insurance_fee > MAX_QUOTE_FEE_VND ||
    (fee.extFees !== undefined && (!Array.isArray(fee.extFees) || fee.extFees.length > 0))
  )
    throw new InvalidCarrierQuoteResponseError();
  return {
    total_fee_vnd: fee.fee + fee.insurance_fee,
    fees: [
      { code: 'BASE_FREIGHT', amount_vnd: fee.fee },
      { code: 'INSURANCE_FEE', amount_vnd: fee.insurance_fee },
    ],
  };
}

export class GhtkQuoteClient implements CarrierQuoteClient {
  constructor(private readonly client: GhtkClient) {}

  async quote(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    signal: AbortSignal,
    address: QuoteAddressIds
  ): Promise<CarrierQuoteOutcome> {
    if (
      account.carrier_code !== 'GHTK' ||
      !account.environment ||
      !this.client.canProbe(account.environment)
    )
      throw new AdapterUnavailableError();
    const query = ghtkFeeQuery(request, address);
    if (!query) throw new AdapterUnavailableError();

    signal.throwIfAborted();
    const reply = await this.client.quoteFee(
      {
        merchant_id: account.merchant_id,
        carrier_account_id: account.id,
        carrier_code: account.carrier_code,
        environment: account.environment,
      },
      query,
      signal
    );
    const privateValues = [request.origin.street_line, request.destination.street_line];
    if (reply.kind === 'REJECTED' && reply.failure_code === 'CARRIER_AUTH_REQUIRED')
      return {
        kind: 'ACCOUNT_ACTION_REQUIRED',
        reason_code: 'CARRIER_AUTH_REQUIRED',
        ...refusalDetails('refusal_message' in reply && reply.refusal_message, privateValues),
      };
    if (reply.kind === 'NOT_SENT' && reply.failure_code === 'CARRIER_UNSUPPORTED')
      return { kind: 'ACCOUNT_ACTION_REQUIRED', reason_code: 'PARTNER_CONFIRMATION_REQUIRED' };
    if (reply.kind !== 'JSON') throw providerError();
    const details = refusalDetails(reply.envelope.message, privateValues);
    if (reply.status !== 200 || reply.envelope.success !== true) {
      if (reply.envelope.success === false && details.refusal_message)
        return { kind: 'UNKNOWN_ERROR', reason_code: 'PROVIDER_ERROR', ...details };
      throw providerError();
    }

    const fee = record(reply.envelope.fee);
    if (fee.delivery === false) {
      return {
        kind: 'UNSUPPORTED',
        reason_code: 'ROUTE_NOT_SERVED',
        ...refusalDetails(fee.reason, privateValues),
      };
    }
    // GHTK documents separate freight and declared-value charges. Do not guess whether
    // unrequested extra charges are applied, or fabricate VAT, ETA, or a COD-specific fee.
    const price = readGhtkPrice(fee);
    return {
      kind: 'QUOTED',
      single_service_detail: {
        delivery: true,
        fees: price.fees,
      },
      options: [
        {
          service_code: 'GHTK_STANDARD',
          total_fee_vnd: price.total_fee_vnd,
          expires_at: null,
        },
      ],
    };
  }
}
