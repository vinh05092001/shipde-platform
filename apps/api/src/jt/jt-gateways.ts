import type { CarrierCancelRequest } from '../shipment-cancel/cancel-gateway';
import type { CarrierCreateRequest } from '../shipment-create/carrier-create-gateway';
import { WAYBILL } from '../shipment-create/carrier-create-gateway';
import { normalizeCarrierLabel, type CarrierLabelRequest } from '../labels/label-carrier-gateway';
import { JtClient, object, unknown, unconfigured, unsupported } from './jt-client';
import { jtTrace } from './jt-trace';

export class JtGateways {
  constructor(readonly client: JtClient) {}

  async create(r: CarrierCreateRequest) {
    if (!this.client.configured) return unconfigured;
    const to = r.recipient,
      from = r.sender,
      address = r.recipient_address;
    if (
      !to ||
      !from?.ward ||
      !from.city ||
      !from.contact_name ||
      !from.contact_phone ||
      !from.address_line ||
      !address.ward ||
      !address.province ||
      !to.recipient_name ||
      !to.recipient_phone ||
      !to.recipient_address ||
      !['SHOP', 'RECIPIENT'].includes(r.fee_payer) ||
      !Number.isSafeInteger(r.weight_gram) ||
      r.weight_gram < 10 ||
      r.weight_gram > 999000 ||
      ![r.cod_vnd, r.declared_value_vnd].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      return unsupported;
    const result = await this.client.call(r, '/order/addOrder', {
      txlogisticId: r.client_reference,
      orderType: 1,
      serviceType: 1,
      deliveryType: 1,
      payType: r.fee_payer === 'SHOP' ? 'PP_PM' : 'CC_CASH',
      productType: 'EXPRESS',
      goodsType: 'bm000010',
      codMoney: r.cod_vnd,
      weight: r.weight_gram / 1000,
      isInsured: r.declared_value_vnd > 0 ? 1 : 0,
      goodsValue: r.declared_value_vnd,
      length: r.length_cm ?? undefined,
      width: r.width_cm ?? undefined,
      height: r.height_cm ?? undefined,
      selfAddress: 1,
      remark: r.note ?? undefined,
      sender: {
        name: from.contact_name,
        mobile: from.contact_phone,
        prov: from.city,
        city: from.district || undefined,
        area: from.ward,
        address: from.address_line,
      },
      receiver: {
        name: to.recipient_name,
        mobile: to.recipient_phone,
        prov: address.province,
        city: address.district ?? undefined,
        area: address.ward,
        address: to.recipient_address,
      },
      items: to.items.map((item) => ({ itemName: item.name, number: item.quantity })),
    });
    if (result.kind !== 'OK') return result;
    const data = object(result.data);
    const { billCode, txlogisticId } = data;
    if (
      Object.hasOwn(data, 'txlogisticId') &&
      (typeof txlogisticId !== 'string' ||
        !txlogisticId.trim() ||
        txlogisticId !== r.client_reference)
    )
      return unknown;
    return typeof billCode === 'string' && WAYBILL.test(billCode)
      ? { kind: 'SUCCEEDED', waybill_code: billCode }
      : unknown;
  }

  async cancel(r: CarrierCancelRequest, signal: AbortSignal) {
    if (!this.client.configured) return unconfigured;
    if (!r.create_reference || !r.reason_code) return unsupported;
    const result = await this.client.call(
      r,
      '/order/cancelOrder',
      { txlogisticId: r.create_reference, reason: r.reason_code },
      signal
    );
    if (result.kind !== 'OK') return result;
    const { txlogisticId, billCode } = object(result.data);
    return (txlogisticId === r.create_reference || billCode === r.tracking_code) &&
      (txlogisticId === undefined || txlogisticId === r.create_reference) &&
      (billCode === undefined || billCode === r.tracking_code)
      ? { kind: 'SUCCEEDED' }
      : unknown;
  }

  async cancelState(r: CarrierCancelRequest, signal: AbortSignal) {
    if (!this.client.configured) return { kind: 'UNSUPPORTED' };
    const result = await this.client.call(
      r,
      '/logistics/trace',
      { billCodes: r.tracking_code },
      signal
    );
    if (result.kind === 'NOT_SENT' && result.failure_code === 'CARRIER_UNSUPPORTED')
      return { kind: 'UNSUPPORTED' };
    const trace = result.kind === 'OK' ? jtTrace(result.data, r.tracking_code) : null;
    if (trace?.kind !== 'EVENTS' || !trace.events.length) return { kind: 'UNKNOWN' };
    const latest = Math.max(...trace.events.map((event) => event.occurred_at.getTime()));
    const current = trace.events.filter((event) => event.occurred_at.getTime() === latest);
    if (current.every((event) => event.raw_status === '105')) return { kind: 'CANCELLED' };
    return current.every((event) => event.raw_status === '103')
      ? { kind: 'ACTIVE' }
      : { kind: 'UNKNOWN' };
  }

  async label(r: CarrierLabelRequest, signal: AbortSignal) {
    if (!r.create_reference) return unsupported;
    const result = await this.client.call(
      r,
      '/order/printOrder',
      { txlogisticId: r.create_reference },
      signal
    );
    if (result.kind !== 'OK') return result;
    const data = object(result.data);
    if (
      (data.txlogisticId !== undefined && data.txlogisticId !== r.create_reference) ||
      (data.billCode !== undefined && data.billCode !== r.tracking_code)
    ) {
      return unknown;
    }
    // A URL-only reply falls through to the label service's normalized shipment label.
    const answer = {
      kind: 'SUCCEEDED',
      format: 'PDF',
      tracking_code: r.tracking_code,
      content_base64: data.base64EncodeContent ?? data.base64Content ?? data.fileContent,
    };
    return normalizeCarrierLabel(answer, r.tracking_code) ? answer : unknown;
  }
}
