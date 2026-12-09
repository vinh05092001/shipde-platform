import { viettelPostOrigin, VTP_PRODUCTION } from '@shipde/config';
import { inspectPdf } from '../attachments/pdf-content';
import type { CarrierProbe, ProbeInput, ProbeOutcome } from '../carrier-accounts/carrier-probe';
import { record, unknown, unsupported } from '../ghn/ghn-client';
import type { AccountTarget, OpenCredentials } from '../ghn/ghn-credentials';
import { MAX_LABEL_BYTES, type CarrierLabelRequest } from '../labels/label-carrier-gateway';
import type { CarrierCancelRequest } from '../shipment-cancel/cancel-gateway';
import { WAYBILL, type CarrierCreateRequest } from '../shipment-create/carrier-create-gateway';
import { boundedBytes, boundedText } from '../tracking-poll/ghn-tracking-answer';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const auth = { kind: 'REJECTED', failure_code: 'CARRIER_AUTH_REQUIRED' } as const;
const rejected = { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' } as const;
const unavailable = { kind: 'NOT_SENT', failure_code: 'CARRIER_UNAVAILABLE' } as const;
type Reply =
  | { kind: 'OK'; data: unknown; message: unknown }
  | { kind: 'REFUSED'; message: unknown }
  | { kind: 'AUTH' | 'INVALID' | 'RATE_LIMITED' | 'UNAVAILABLE' };
/**
 * D5 (FEAT-CAR-10 D7): VTP refusal messages that prove createOrder or UpdateOrder was refused
 * without effect. VTP replies carry no machine-readable error code and no sandbox evidence names a
 * definitive one yet, so the allowlist starts empty; sandbox evidence may extend it.
 */
const DEFINITIVE: ReadonlySet<string> = new Set<string>();
const refused = (reply: Reply) =>
  reply.kind === 'AUTH' ? auth : reply.kind === 'REFUSED' ? rejected : unknown;
/**
 * D11: before createOrder is sent nothing can have been booked. A refusal is final, and any other
 * failure of the inventory or pricing read (outage, rate limit, timeout, malformed answer) is
 * NOT_SENT, so the shop can retry instead of waiting on a scan of a parcel that does not exist.
 */
const preSend = (reply: Reply) =>
  reply.kind === 'AUTH' ? auth : reply.kind === 'REFUSED' ? rejected : unavailable;
/** D12: shipment storage uppercases waybills, so our reference in any case is not a waybill. */
export const isOwnReference = (code: string, reference: string) =>
  code.toUpperCase() === reference.toUpperCase();
/** D5: after a create or cancel is sent, only an allowlisted refusal is final; the rest reconcile. */
const settled = (reply: Reply) =>
  reply.kind === 'AUTH'
    ? auth
    : reply.kind === 'REFUSED' && typeof reply.message === 'string' && DEFINITIVE.has(reply.message)
      ? rejected
      : unknown;

export const isViettelPost = (code: string) => code === 'VIETTEL_POST';
function id(value: unknown) {
  const numeric = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof numeric === 'number' && Number.isSafeInteger(numeric) && numeric > 0
    ? numeric
    : null;
}
function inventoryId(row: Record<string, unknown>) {
  return id(row.groupaddressId ?? row.GROUPADDRESS_ID);
}
function waybill(value: unknown) {
  const code = typeof value === 'number' && id(value) ? String(value) : value;
  return typeof code === 'string' && WAYBILL.test(code) ? code : null;
}

export class ViettelPostClient implements CarrierProbe {
  private readonly origin: string;
  readonly environment: string;
  private readonly printOrigin: string;
  constructor(
    base: string | undefined,
    private readonly credentials: OpenCredentials,
    private readonly send: Fetch = (url, init) => fetch(url, init),
    private readonly timeoutMs = 7000
  ) {
    const origin = viettelPostOrigin(base);
    if (!origin) throw new Error('Invalid VTP_API_BASE_URL');
    this.origin = origin;
    const production = origin === VTP_PRODUCTION;
    this.environment = production ? 'production' : 'sandbox';
    this.printOrigin = production
      ? 'https://digitalize.viettelpost.vn'
      : 'https://dev-release-print.viettelpost.vn';
  }

  canProbe(environment: string) {
    return environment === this.environment;
  }
  private async request(
    token: string,
    path: string,
    signal: AbortSignal,
    body?: Record<string, unknown>
  ): Promise<Reply> {
    signal.throwIfAborted();
    const res = await this.send(this.origin + '/v2/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Token: token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal,
      redirect: 'error',
    });
    if (![200, 400, 422].includes(res.status)) {
      await res.body?.cancel();
      if (res.status === 401 || res.status === 403) return { kind: 'AUTH' };
      return { kind: res.status === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE' };
    }
    const text = await boundedText(res);
    if (!text) return { kind: 'INVALID' };
    signal.throwIfAborted();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: 'INVALID' };
    }
    const { status, error, data, message } = record(parsed);
    if (status === 401 || status === 403) return { kind: 'AUTH' };
    if (status === 429) return { kind: 'RATE_LIMITED' };
    if (error === true && (status === 400 || status === 422)) return { kind: 'REFUSED', message };
    // Inspect decoded strings too: provider errors can echo headers using JSON escapes.
    if (JSON.stringify(parsed).includes(JSON.stringify(token).slice(1, -1)))
      return { kind: 'INVALID' };
    if (res.ok && path === 'order/getPriceAll' && Array.isArray(parsed))
      return { kind: 'OK', data: parsed, message: null };
    return res.ok && status === 200 && error === false
      ? { kind: 'OK', data, message }
      : { kind: 'INVALID' };
  }

  async probe(input: ProbeInput, parent: AbortSignal): Promise<ProbeOutcome> {
    if (!this.canProbe(input.environment)) return { kind: 'UNAVAILABLE' };
    const signal = AbortSignal.any([parent, AbortSignal.timeout(this.timeoutMs)]);
    try {
      const r = await this.request(input.token, 'user/listInventory', signal);
      if (r.kind === 'AUTH') return { kind: 'REJECTED' };
      if (r.kind === 'RATE_LIMITED' || r.kind === 'UNAVAILABLE') return { kind: r.kind };
      if (r.kind !== 'OK' || !Array.isArray(r.data)) return { kind: 'INVALID_RESPONSE' };
      const shops: string[] = [];
      for (const row of r.data) {
        const inventory = inventoryId(record(row));
        if (!inventory) return { kind: 'INVALID_RESPONSE' };
        shops.push(String(inventory));
      }
      return { kind: 'AUTHENTICATED', shops };
    } catch {
      return { kind: signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE' };
    }
  }

  private async account(target: AccountTarget, mutation: boolean, capability?: 'SERVICEABILITY') {
    if (!isViettelPost(target.carrier_code) || !this.canProbe(target.environment))
      return unsupported;
    return (await this.credentials(target, mutation, capability)) ?? unavailable;
  }

  async create(r: CarrierCreateRequest) {
    const to = r.recipient;
    const { province, district, ward } = r.recipient_address;
    if (
      !to ||
      !id(province) ||
      !id(ward) ||
      (district !== null && !id(district)) ||
      !['SHOP', 'RECIPIENT'].includes(r.fee_payer)
    )
      return unsupported;
    const signal = AbortSignal.timeout(this.timeoutMs);
    let sent = false;
    try {
      const account = await this.account(r, true, 'SERVICEABILITY');
      if ('kind' in account) return account;
      const inventory = await this.request(account.token, 'user/listInventory', signal);
      if (inventory.kind !== 'OK') return preSend(inventory);
      if (!Array.isArray(inventory.data)) return unavailable;
      const store = inventory.data
        .map(record)
        .find((row) => String(inventoryId(row)) === account.shopId);
      if (!store) return unavailable;
      const fromProvince = id(store.provinceId ?? store.SENDER_PROVINCE);
      const fromDistrict = id(store.districtId ?? store.SENDER_DISTRICT);
      const fromWard = id(store.wardsId ?? store.SENDER_WARD);
      if (
        !fromProvince ||
        !fromWard ||
        ![store.name, store.phone, store.address].every(
          (value) => typeof value === 'string' && value.trim()
        )
      )
        return unavailable;
      const route = {
        SENDER_PROVINCE: fromProvince,
        SENDER_DISTRICT: fromDistrict ?? undefined,
        SENDER_WARD: fromWard,
        RECEIVER_PROVINCE: id(province),
        RECEIVER_DISTRICT: id(district) ?? undefined,
        RECEIVER_WARD: id(ward),
        PRODUCT_WEIGHT: r.weight_gram,
        PRODUCT_PRICE: r.declared_value_vnd,
        PRODUCT_TYPE: 'HH',
        MONEY_COLLECTION: r.cod_vnd,
      };
      const prices = await this.request(account.token, 'order/getPriceAll', signal, route);
      if (prices.kind !== 'OK') return preSend(prices);
      if (!Array.isArray(prices.data)) return unavailable;
      if (!prices.data.length) return unsupported;
      const service = record(prices.data[0]).MA_DV_CHINH;
      if (typeof service !== 'string' || !service.trim()) return unavailable;
      const payment = r.fee_payer === 'SHOP' ? (r.cod_vnd > 0 ? 3 : 1) : r.cod_vnd > 0 ? 2 : 4;
      // From here the order may reach VTP, so every failure is an unknown outcome.
      sent = true;
      const result = await this.request(account.token, 'order/createOrder', signal, {
        ...route,
        GROUPADDRESS_ID: inventoryId(store),
        ORDER_NUMBER: r.client_reference,
        ORDER_SERVICE: service,
        ORDER_PAYMENT: payment,
        ORDER_NOTE: r.note ?? '',
        SENDER_FULLNAME: store.name,
        SENDER_PHONE: store.phone,
        SENDER_ADDRESS: store.address,
        RECEIVER_FULLNAME: to.recipient_name,
        RECEIVER_PHONE: to.recipient_phone,
        RECEIVER_ADDRESS: to.recipient_address,
        PRODUCT_NAME: to.items.map((i) => i.name).join(', '),
        PRODUCT_QUANTITY: to.items.reduce((sum, i) => sum + i.quantity, 0),
        PRODUCT_LENGTH: r.length_cm ?? undefined,
        PRODUCT_WIDTH: r.width_cm ?? undefined,
        PRODUCT_HEIGHT: r.height_cm ?? undefined,
      });
      if (result.kind !== 'OK') return settled(result);
      const data = record(result.data);
      // D6 (FEAT-CAR-10 D8/D12): an echoed reference that is not ours may name another order's
      // waybill, so reconcile it. An absent echo keeps the waybill of this request.
      if (Object.hasOwn(data, 'ORDER_REFERENCE')) {
        const echo = data.ORDER_REFERENCE;
        if (typeof echo !== 'string' || !echo || echo !== r.client_reference) return unknown;
      }
      const code = waybill(data.ORDER_NUMBER);
      return code && !isOwnReference(code, r.client_reference)
        ? { kind: 'SUCCEEDED', waybill_code: code }
        : unknown;
    } catch {
      return sent ? unknown : unavailable;
    }
  }

  async cancel(r: CarrierCancelRequest, parent: AbortSignal) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(this.timeoutMs)]);
    try {
      const account = await this.account(r, true);
      if ('kind' in account) return account;
      const reply = await this.request(account.token, 'order/UpdateOrder', signal, {
        TYPE: 4,
        ORDER_NUMBER: r.tracking_code,
      });
      if (reply.kind !== 'OK') return settled(reply);
      // D7 (FEAT-CAR-10 D9): only an explicit `data: null` acknowledgement or a row for this
      // waybill is final. `true`, an array, another waybill or a missing `data` reconciles.
      if (reply.data === null) return { kind: 'SUCCEEDED' };
      const data = reply.data;
      return data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        waybill(record(data).ORDER_NUMBER) === r.tracking_code
        ? { kind: 'SUCCEEDED' }
        : unknown;
    } catch {
      return unknown;
    }
  }

  async label(r: CarrierLabelRequest, parent: AbortSignal) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(this.timeoutMs)]);
    try {
      const account = await this.account(r, false);
      if ('kind' in account) return account;
      const reply = await this.request(account.token, 'order/printing-code', signal, {
        EXPIRY_TIME: Date.now() + 300_000,
        ORDER_ARRAY: [r.tracking_code],
      });
      if (reply.kind !== 'OK') return refused(reply);
      if (typeof reply.message !== 'string' || !reply.message.trim() || reply.message.length > 2048)
        return unknown;
      const url = new URL('/DigitalizePrint/report.do', this.printOrigin);
      url.search = new URLSearchParams({
        type: '1',
        bill: reply.message,
        showPostage: '0',
      }).toString();
      signal.throwIfAborted();
      const res = await this.send(url.href, { method: 'GET', signal, redirect: 'error' });
      if (
        res.status !== 200 ||
        res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/pdf'
      ) {
        await res.body?.cancel();
        return unknown;
      }
      const pdf = await boundedBytes(res, MAX_LABEL_BYTES);
      if (
        !pdf ||
        pdf.includes(account.token) ||
        pdf.includes(reply.message) ||
        (await inspectPdf(pdf)) ||
        signal.aborted
      )
        return unknown;
      return {
        kind: 'SUCCEEDED',
        format: 'PDF',
        tracking_code: r.tracking_code,
        content_base64: pdf.toString('base64'),
      };
    } catch {
      return unknown;
    }
  }
}
