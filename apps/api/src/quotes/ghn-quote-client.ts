import { GHN_QUOTE_PATH, type GhnClient } from '../ghn/ghn-client';
import type { AccountTarget } from '../ghn/ghn-credentials';
import type { CarrierQuoteClient, CarrierQuoteOutcome, QuoteAccount } from './carrier-quote-client';
import {
  positiveInteger,
  readFee,
  readLeadtime,
  readServices,
  slaFromLeadtime,
} from './ghn-quote-answer';
import type { QuoteAddressIds } from './quote-address';
import type { LiveQuoteRequest } from './quote-input';

const unsupported = (reason_code: string) => ({ kind: 'UNSUPPORTED', reason_code }) as const;
const authRequired = {
  kind: 'ACCOUNT_ACTION_REQUIRED',
  reason_code: 'CARRIER_AUTH_REQUIRED',
} as const;
// An estimate is optional. Do not spend the full account budget on one after obtaining the price.
const EDD_TIMEOUT_MS = 500;
const SERVICE_BATCH_SIZE = 4;

function mappedId(value: string | null) {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return positiveInteger(id) ? id : null;
}

export function routeEnd(
  prefix: 'from' | 'to',
  address: QuoteAddressIds['origin'],
  addressV2?: string
) {
  if (address.district === null) {
    const ward = mappedId(address.ward);
    if (ward === null || mappedId(address.province) === null || !addressV2) return null;
    const fields = {
      [`is_new_${prefix}_address`]: true,
      [`${prefix}_ward_id_v2`]: ward,
      [`${prefix}_address_v2`]: addressV2,
    };
    return { fee: fields, services: fields };
  }
  const id = mappedId(address.district);
  if (id === null || !address.ward) return null;
  return {
    fee: { [`${prefix}_district_id`]: id, [`${prefix}_ward_code`]: address.ward },
    services: { [`${prefix}_district`]: id },
  };
}

type Reply = Awaited<ReturnType<GhnClient['call']>>;
function refusal(answer: Exclude<Reply, { kind: 'OK' }>) {
  const details =
    'refusal_message' in answer && answer.refusal_message
      ? { refusal_message: answer.refusal_message }
      : {};
  if (answer.kind === 'REJECTED' && answer.failure_code === 'CARRIER_AUTH_REQUIRED')
    return { ...authRequired, ...details };
  if (answer.kind === 'NOT_SENT' && answer.failure_code === 'CARRIER_UNSUPPORTED')
    return unsupported('CARRIER_UNSUPPORTED');
  // Unrecognized provider replies, transport failures and temporary catalog refusals do not
  // show up as route refusals. In particular, WARD_IS_INVALID can mean GHN could not
  // resolve a names-only address. The fan-out owns TIMEOUT based on the account deadline.
  if (details.refusal_message)
    return { kind: 'UNKNOWN_ERROR', reason_code: 'PROVIDER_ERROR', ...details } as const;
  throw new Error('PROVIDER_ERROR');
}

export class GhnQuoteClient implements CarrierQuoteClient {
  constructor(
    private readonly transport: Pick<GhnClient, 'call' | 'environment'>,
    private readonly now: () => number = Date.now
  ) {}

  async quote(
    account: QuoteAccount,
    request: LiveQuoteRequest,
    signal: AbortSignal,
    address: QuoteAddressIds
  ): Promise<CarrierQuoteOutcome> {
    signal.throwIfAborted();
    if (account.carrier_code !== 'GHN' || account.environment !== this.transport.environment)
      return unsupported('CARRIER_UNSUPPORTED');
    const origin = routeEnd('from', address.origin, address.ghnAddressV2?.origin);
    const destination = routeEnd('to', address.destination, address.ghnAddressV2?.destination);
    // Never fall back to canonical IDs or omit pickup (GHN would use the registered shop instead).
    if (!origin || !destination) return unsupported('ADDRESS_FORMAT_UNSUPPORTED');
    const twoTier = address.origin.district === null || address.destination.district === null;

    const target: AccountTarget = {
      merchant_id: account.merchant_id,
      carrier_account_id: account.id,
      carrier_code: account.carrier_code,
      environment: account.environment,
    };
    const local = new AbortController();
    const active = AbortSignal.any([signal, local.signal]);
    try {
      const services = await this.transport.call(
        target,
        GHN_QUOTE_PATH.services,
        { ...origin.services, ...destination.services },
        false,
        active
      );
      active.throwIfAborted();
      if (services.kind !== 'OK') return refusal(services);
      const found = readServices(services.data);
      if (!found.length) return unsupported('ROUTE_NOT_SERVED');
      const selected = found.filter(
        ({ code }) => !request.service_codes || request.service_codes.includes(code)
      );
      const parcel = {
        weight: request.parcel.weight_gram,
        length: request.parcel.length_cm ?? undefined,
        width: request.parcel.width_cm ?? undefined,
        height: request.parcel.height_cm ?? undefined,
      };
      const options = [];
      for (let i = 0; i < selected.length; i += SERVICE_BATCH_SIZE) {
        const batch = await Promise.all(
          selected.slice(i, i + SERVICE_BATCH_SIZE).map(async (service) => {
            const body = {
              ...origin.fee,
              ...destination.fee,
              ...parcel,
              service_type_id: service.type,
            };
            const answer = await this.transport.call(
              target,
              GHN_QUOTE_PATH.fee,
              {
                ...body,
                insurance_value: request.parcel.declared_value_vnd,
                cod_value: request.cod_amount_vnd,
                coupon: null,
              },
              false,
              active
            );
            active.throwIfAborted();
            return answer.kind === 'OK'
              ? { option: { service_code: service.code, ...readFee(answer.data) }, body }
              : { failure: refusal(answer) };
          })
        );
        for (const result of batch) {
          if (result.failure) return result.failure;
          options.push(result);
        }
      }
      if (twoTier) {
        // The standalone GHN leadtime endpoint documents only legacy addresses.
        return {
          kind: 'QUOTED',
          options: options.map(({ option }) => ({ ...option, estimated_delivery_at: null })),
        };
      }
      const nowMs = this.now();
      const edd = new AbortController();
      const eddSignal = AbortSignal.any([active, edd.signal]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const missing = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          resolve(null);
          edd.abort();
        }, EDD_TIMEOUT_MS);
      });
      // Reuse one estimate per service type. Fee/SLA are both requested by type in the GHN API.
      const estimates = new Map<number, Promise<string | null>>();
      let priced;
      try {
        priced = await Promise.all(
          options.map(async ({ option, body }) => {
            let estimated = estimates.get(body.service_type_id);
            if (!estimated) {
              estimated = this.transport
                .call(target, GHN_QUOTE_PATH.leadtime, body, false, eddSignal)
                .then((answer) => (answer.kind === 'OK' ? readLeadtime(answer.data) : null));
              estimates.set(body.service_type_id, estimated);
            }
            const estimated_delivery_at = await Promise.race([estimated, missing]);
            return {
              ...option,
              estimated_delivery_at,
              sla_days: slaFromLeadtime(estimated_delivery_at, nowMs),
            };
          })
        );
      } finally {
        clearTimeout(timer);
      }
      active.throwIfAborted();
      return { kind: 'QUOTED', options: priced };
    } finally {
      local.abort();
    }
  }
}
