import type {
  CarrierCreateGateway,
  CarrierCreateRequest,
  CarrierLookupRequest,
} from '../shipment-create/carrier-create-gateway';
import { WAYBILL } from '../shipment-create/carrier-create-gateway';
import type { CarrierCancelGateway, CarrierCancelRequest } from '../shipment-cancel/cancel-gateway';
import type { CarrierLabelGateway, CarrierLabelRequest } from '../labels/label-carrier-gateway';
import type {
  CarrierUpdateGateway,
  CarrierUpdateRequest,
  CarrierUpdateLookupRequest,
} from '../shipment-update/carrier-update-gateway';
import { expired, GhnClient, record, unknown, unsupported } from './ghn-client';

const isGhn = (code: string) => code === 'GHN';
const unresolved = { kind: 'UNKNOWN' } as const;
function failedLookup(response: Awaited<ReturnType<GhnClient['detail']>>) {
  return response.kind === 'NOT_SENT' && response.failure_code === 'CARRIER_UNSUPPORTED'
    ? ({ kind: 'UNSUPPORTED' } as const)
    : unresolved;
}
const payment = (payer: string) => (payer === 'SHOP' ? 1 : payer === 'RECIPIENT' ? 2 : null);
const validCode = (value: unknown): value is string =>
  typeof value === 'string' && WAYBILL.test(value);
const validId = (value: string | null) =>
  !!value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

export class GhnCreateGateway implements CarrierCreateGateway {
  constructor(private readonly client: GhnClient) {}
  get environment() {
    return this.client.environment;
  }
  supportsCreate = isGhn;
  supportsLookup = isGhn;
  async create(r: CarrierCreateRequest) {
    if (this.client.isQuoteExpired(r.selected_quote?.expires_at_ms)) return expired;
    if (r.selected_quote && !r.selected_quote.route)
      return { kind: 'NOT_SENT', failure_code: 'QUOTE_ROUTE_UNSUPPORTED' } as const;
    const { recipient: to, recipient_address: address } = r;
    const payer = payment(r.fee_payer);
    const serviceId = r.service_code?.match(/^GHN_([1-9]\d*)$/)?.[1];
    if (r.service_code !== undefined && (!serviceId || !validId(serviceId))) return unsupported;
    if (
      !isGhn(r.carrier_code) ||
      !to ||
      !payer ||
      !address.ward ||
      r.weight_gram > 50000 ||
      r.cod_vnd > 50000000
    )
      return unsupported;
    let destination;
    if (address.district !== null) {
      if (!validId(address.district)) return unsupported;
      destination = { to_district_id: Number(address.district), to_ward_code: address.ward };
    } else {
      if (!validId(address.ward) || !to.recipient_ward) return unsupported;
      destination = {
        is_new_to_address: true,
        to_ward_id_v2: Number(address.ward),
        to_ward_name: to.recipient_ward,
        to_province_name: to.recipient_province,
        to_address_v2: to.recipient_address,
      };
    }
    const response = await this.client.call(
      r,
      'shipping-order/create',
      {
        client_order_code: r.client_reference,
        to_name: to.recipient_name,
        to_phone: to.recipient_phone,
        to_address: to.recipient_address,
        ...destination,
        ...r.selected_quote?.route,
        items: to.items,
        weight: r.weight_gram,
        length: r.length_cm ?? undefined,
        width: r.width_cm ?? undefined,
        height: r.height_cm ?? undefined,
        insurance_value: r.declared_value_vnd,
        cod_amount: r.cod_vnd,
        payment_type_id: payer,
        note: r.note ?? '',
        ...(serviceId
          ? { service_id: Number(serviceId) }
          : { service_type_id: r.weight_gram < 20000 ? 2 : 5 }),
        required_note: 'KHONGCHOXEMHANG',
      },
      true,
      undefined,
      r.selected_quote?.expires_at_ms
    );
    if (response.kind !== 'OK') return response.kind === 'ABSENT' ? unknown : response;
    const data = record(response.data);
    // D8: an echoed reference that is not ours may name another order's waybill, so reconcile it.
    // GHN's documented create reply has no echo; an absent one keeps the waybill of this request.
    if (Object.hasOwn(data, 'client_order_code')) {
      const echo = data.client_order_code;
      if (typeof echo !== 'string' || !echo || echo !== r.client_reference) return unknown;
    }
    return validCode(data.order_code)
      ? { kind: 'SUCCEEDED', waybill_code: data.order_code }
      : unknown;
  }
  async lookup(r: CarrierLookupRequest) {
    const response = await this.client.detail(r, 'client_order_code', r.client_reference);
    if (response.kind === 'ABSENT') return { kind: 'NOT_FOUND' };
    if (response.kind !== 'OK') return failedLookup(response);
    const data = record(response.data);
    return data.client_order_code === r.client_reference && validCode(data.order_code)
      ? { kind: 'FOUND', waybill_code: data.order_code }
      : unresolved;
  }
}

export class GhnCancelGateway implements CarrierCancelGateway {
  constructor(private readonly client: GhnClient) {}
  supportsCancel = isGhn;
  supportsLookup = isGhn;
  async cancel(r: CarrierCancelRequest, signal: AbortSignal) {
    const response = await this.client.call(
      r,
      'switch-status/cancel',
      { order_codes: [r.tracking_code] },
      true,
      signal
    );
    if (response.kind === 'REJECTED') return { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' };
    if (response.kind !== 'OK') return response.kind === 'ABSENT' ? unknown : response;
    const row =
      Array.isArray(response.data) && response.data.length === 1 ? record(response.data[0]) : {};
    if (row.order_code !== r.tracking_code) return unknown;
    if (row.result === false) return { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' };
    return row.result === true ? { kind: 'SUCCEEDED' } : unknown;
  }
  async lookup(r: CarrierCancelRequest, signal: AbortSignal) {
    const response = await this.client.detail(r, 'order_code', r.tracking_code, signal);
    if (response.kind !== 'OK') return unresolved;
    const data = record(response.data);
    if (data.order_code !== r.tracking_code) return unresolved;
    if (data.status === 'cancel') return { kind: 'CANCELLED' };
    return ['ready_to_pick', 'picking', 'money_collect_picking'].includes(String(data.status))
      ? { kind: 'ACTIVE' }
      : unresolved;
  }
}

export class GhnLabelGateway implements CarrierLabelGateway {
  constructor(private readonly client: GhnClient) {}
  supportsLabel = isGhn;
  getLabel(r: CarrierLabelRequest, signal: AbortSignal) {
    return isGhn(r.carrier_code)
      ? this.client.label(r, r.tracking_code, signal)
      : Promise.resolve({ kind: 'NOT_SENT' });
  }
}

const fields = {
  weight_gram: 'weight',
  length_cm: 'length',
  width_cm: 'width',
  height_cm: 'height',
  declared_value_vnd: 'insurance_value',
  cod_vnd: 'cod_amount',
  fee_payer: 'payment_type_id',
  note: 'note',
} as const;

export class GhnUpdateGateway implements CarrierUpdateGateway {
  constructor(private readonly client: GhnClient) {}
  supportsUpdate = isGhn;
  supportsLookup = isGhn;
  async update(r: CarrierUpdateRequest) {
    if (!r.changed_fields.length) return unsupported;
    const patch: Record<string, unknown> = { order_code: r.waybill_code };
    for (const field of r.changed_fields) {
      if (!Object.hasOwn(fields, field) || field === 'cod_vnd') return unsupported;
      const key = field as keyof typeof fields;
      const value =
        key === 'fee_payer' ? payment(r.fee_payer) : key === 'note' ? (r.note ?? '') : r[key];
      if (value === null) return unsupported;
      patch[fields[key]] = value;
    }
    const response = await this.client.call(r, 'shipping-order/update', patch, true);
    if (response.kind !== 'OK') return response.kind === 'ABSENT' ? unknown : response;
    // D9: only GHN's documented `data: null` acknowledgement, or a row for this waybill with a
    // boolean `result`, is final. Anything else (`"false"`, another waybill, no result) reconciles.
    if (response.data === null) return { kind: 'SUCCEEDED', fee_vnd: null };
    const data = record(response.data);
    if (data.order_code !== r.waybill_code) return unknown;
    if (data.result === false) return { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' };
    return data.result === true ? { kind: 'SUCCEEDED', fee_vnd: data.total_fee ?? null } : unknown;
  }
  async lookup(r: CarrierUpdateLookupRequest) {
    const response = await this.client.detail(r, 'order_code', r.waybill_code);
    if (response.kind !== 'OK') return failedLookup(response);
    const data = record(response.data);
    if (data.order_code !== r.waybill_code) return unresolved;
    const content: Record<string, unknown> = {};
    for (const [local, remote] of Object.entries(fields)) {
      if (!Object.hasOwn(data, remote)) continue;
      const value = data[remote];
      content[local] =
        local === 'fee_payer'
          ? value === 1
            ? 'SHOP'
            : value === 2
              ? 'RECIPIENT'
              : undefined
          : value;
    }
    return { kind: 'FOUND', content, fee_vnd: data.total_fee ?? null };
  }
}
