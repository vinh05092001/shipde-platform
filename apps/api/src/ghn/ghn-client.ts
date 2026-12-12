import { GHN_PRODUCTION, ghnOrigin } from '@shipde/config';
import { authRefusalDetails, refusalDetails } from '../quotes/quote-refusal';
import { GhnProbe } from '../carrier-accounts/carrier-probe';
import { boundedText } from '../tracking-poll/ghn-tracking-answer';
import type { AccountTarget, OpenCredentials, GhnCredentials } from './ghn-credentials';
import { printDocument } from './ghn-label';
import { GhnStationClient } from './ghn-stations';

const PREFIX = '/shiip/public-api';
export const GHN_QUOTE_PATH = {
  services: 'shipping-order/available-services',
  fee: 'shipping-order/fee',
  leadtime: 'shipping-order/leadtime',
} as const;

function capabilityFor(path: string) {
  if (path === 'shipping-order/create') return 'SERVICEABILITY';
  if (path.startsWith('shipping-order/detail-by-client-code?')) return 'LOOKUP_BY_CLIENT_REF';
  if (path === GHN_QUOTE_PATH.services || path === GHN_QUOTE_PATH.fee) return 'QUOTE';
  if (path === GHN_QUOTE_PATH.leadtime) return 'EDD';
  return undefined;
}
export const unknown = { kind: 'OUTCOME_UNKNOWN' } as const;
export const unsupported = { kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' } as const;
const unavailable = { kind: 'NOT_SENT', failure_code: 'CARRIER_UNAVAILABLE' } as const;
export const expired = { kind: 'NOT_SENT', failure_code: 'QUOTE_EXPIRED' } as const;
const rejected = { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' } as const;
const auth = { kind: 'REJECTED', failure_code: 'CARRIER_AUTH_REQUIRED' } as const;
/**
 * D7: GHN `code_message` values that prove the request was refused without effect. The list is an
 * allowlist on purpose; sandbox evidence may extend it, never a match on timeout wording.
 */
const DEFINITIVE: ReadonlySet<string> = new Set(['VALIDATION_ERROR']);
type Answer =
  | ((typeof unknown | typeof rejected | typeof auth) & { refusal_message?: string })
  | typeof unsupported
  | typeof unavailable
  | typeof expired
  | { kind: 'ABSENT' }
  | {
      kind: 'OK';
      data: unknown;
      exchange?: { request_body: string; response_body: string; received_at_ms: number };
    };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export class GhnClient extends GhnProbe {
  readonly stations: GhnStationClient;
  private readonly origin: string;
  readonly environment: string;
  constructor(
    base: string | undefined,
    private readonly credentials: OpenCredentials,
    private readonly send: Fetch = (url, init) => fetch(url, init),
    private readonly timeoutMs = 7000,
    private readonly now: () => number = Date.now
  ) {
    const origin = ghnOrigin(base);
    if (!origin) throw new Error('Invalid GHN_API_BASE_URL');
    const environment = origin === GHN_PRODUCTION ? 'production' : 'sandbox';
    super({ [environment]: origin + PREFIX }, send, 'GET');
    this.environment = environment;
    this.origin = origin;
    this.stations = new GhnStationClient(
      environment,
      credentials,
      (account, path, signal) => this.transport(account, path, undefined, signal),
      timeoutMs
    );
  }

  isQuoteExpired(expiresAtMs?: number): boolean {
    return expiresAtMs !== undefined && this.now() >= expiresAtMs;
  }

  async call(
    target: AccountTarget,
    path: string,
    body?: Record<string, unknown>,
    mutation = false,
    parent?: AbortSignal,
    expiresAtMs?: number
  ): Promise<Answer> {
    if (target.carrier_code !== 'GHN' || target.environment !== this.environment)
      return unsupported;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
    try {
      signal.throwIfAborted();
      if (this.isQuoteExpired(expiresAtMs)) return expired;
      const account = await this.credentials(target, mutation, capabilityFor(path)).catch(
        () => null
      );
      if (this.isQuoteExpired(expiresAtMs)) return expired;
      if (signal.aborted) return unknown;
      if (!account) return unavailable;
      if ('kind' in account) return account;
      if (path === GHN_QUOTE_PATH.services) {
        const shopId = Number(account.shopId);
        if (!Number.isSafeInteger(shopId) || shopId <= 0) return unavailable;
        body = { ...body, shop_id: shopId };
      }
      if (path === 'shipping-order/create' && body) {
        const service = await this.availableService(account, body, signal, expiresAtMs).catch(
          () => unknown
        );
        if (service.kind !== 'OK') return this.isQuoteExpired(expiresAtMs) ? expired : service;
        body = { ...body, service_type_id: undefined, service_id: service.data };
      }
      return await this.request(
        account,
        path,
        body,
        signal,
        capabilityFor(path) === 'QUOTE',
        expiresAtMs
      );
    } catch {
      return unknown;
    } finally {
      clearTimeout(timer);
    }
  }

  private async availableService(
    account: GhnCredentials,
    body: Record<string, unknown>,
    signal: AbortSignal,
    expiresAtMs?: number
  ): Promise<Answer> {
    const shop = await this.probe(
      { token: account.token, shopId: account.shopId, environment: this.environment },
      signal,
      () => !this.isQuoteExpired(expiresAtMs)
    );
    if (shop.kind === 'REJECTED') return auth;
    if (shop.kind !== 'AUTHENTICATED') return unknown;
    const fromNew = body.is_new_from_address === true;
    if (!shop.shops.includes(account.shopId)) return unavailable;
    const district = body.from_district_id ?? shop.pickupDistrict;
    if (!fromNew && !district) return unavailable;
    if (!Number.isSafeInteger(Number(account.shopId))) return unsupported;
    const response = await this.request(
      account,
      'shipping-order/available-services',
      {
        shop_id: Number(account.shopId),
        ...(fromNew
          ? {
              is_new_from_address: true,
              from_ward_id_v2: body.from_ward_id_v2,
              from_address_v2: body.from_address_v2,
            }
          : { from_district: district }),
        ...(body.is_new_to_address === true
          ? {
              is_new_to_address: true,
              to_ward_id_v2: body.to_ward_id_v2,
              to_address_v2: body.to_address_v2,
            }
          : { to_district: body.to_district_id }),
      },
      signal,
      false,
      expiresAtMs
    );
    if (response.kind !== 'OK') return response.kind === 'ABSENT' ? unavailable : response;
    if (!Array.isArray(response.data)) return unknown;
    const services = response.data.map(record);
    if (
      services.some(
        (s) =>
          !Number.isSafeInteger(s.service_type_id) ||
          !Number.isSafeInteger(s.service_id) ||
          Number(s.service_id) <= 0
      )
    )
      return unknown;
    const service = services.find((s) =>
      body.service_id !== undefined
        ? s.service_id === body.service_id
        : s.service_type_id === body.service_type_id
    );
    return service ? { kind: 'OK', data: service.service_id } : unsupported;
  }

  private transport(
    account: GhnCredentials,
    path: string,
    body: string | undefined,
    signal: AbortSignal
  ): Promise<Response> {
    signal.throwIfAborted();
    return this.send(this.origin + PREFIX + '/v2/' + path, {
      method: body ? 'POST' : 'GET',
      body,
      headers: { 'Content-Type': 'application/json', Token: account.token, ShopId: account.shopId },
      signal,
      redirect: 'error',
    });
  }

  private async request(
    account: GhnCredentials,
    path: string,
    body: Record<string, unknown> | undefined,
    signal: AbortSignal,
    quoteRead = false,
    expiresAtMs?: number
  ): Promise<Answer> {
    const requestBody = body && JSON.stringify(body);
    if (this.isQuoteExpired(expiresAtMs)) return expired;
    const res = await this.transport(account, path, requestBody, signal);
    const privateValues = [
      account.token,
      account.shopId,
      body?.from_address_v2,
      body?.to_address_v2,
    ];
    if (quoteRead && (res.status === 401 || res.status === 403))
      return { ...auth, ...(await authRefusalDetails(res, 'message', privateValues)) };
    if (![200, 400, 404, 422].includes(res.status)) {
      await res.body?.cancel();
      return res.status === 401 || res.status === 403 ? auth : unknown;
    }
    const text = await boundedText(res);
    if (!text) return unknown;
    const envelope = record(JSON.parse(text));
    if (res.ok && envelope.code === 200 && Object.hasOwn(envelope, 'data')) {
      const shop = record(envelope.data).shop_id;
      if ((shop !== undefined && String(shop) !== account.shopId) || text.includes(account.token))
        return unknown;
      return {
        kind: 'OK',
        data: envelope.data,
        ...(requestBody &&
          (path === GHN_QUOTE_PATH.fee || path === GHN_QUOTE_PATH.leadtime) && {
            exchange: {
              request_body: requestBody,
              response_body: text,
              received_at_ms: Date.now(),
            },
          }),
      };
    }
    const fee = path === GHN_QUOTE_PATH.fee;
    const details = quoteRead ? refusalDetails(envelope.message, privateValues) : {};
    if (envelope.code === 401 || envelope.code === 403) return { ...auth, ...details };
    if (typeof envelope.code === 'number' && [400, 404, 422].includes(envelope.code)) {
      if (
        envelope.code_message === 'CLIENT_NOT_OWNER_OF_SHOP' ||
        ((fee || path === GHN_QUOTE_PATH.services) &&
          envelope.code_message === 'CLIENT_NOT_BELONG_OF_SHOP')
      ) {
        return { ...auth, ...details };
      }
      if (fee && (envelope.code === 422 || envelope.code_message === 'WARD_IS_INVALID'))
        return { ...rejected, ...details };
      if (envelope.code_message === 'ORDER_NOT_FOUND') return { kind: 'ABSENT' };
      // D7: only a listed business rejection is final. GHN can report a timeout in `message` under
      // a 400 envelope, so any other code may still have applied and goes to reconciliation.
      if (typeof envelope.code_message === 'string' && DEFINITIVE.has(envelope.code_message))
        return { ...rejected, ...details };
      return { ...unknown, ...details };
    }
    return unknown;
  }

  detail(
    target: AccountTarget,
    key: 'order_code' | 'client_order_code',
    value: string,
    signal?: AbortSignal
  ) {
    const endpoint = key === 'order_code' ? 'detail' : 'detail-by-client-code';
    return this.call(
      target,
      `shipping-order/${endpoint}?${key}=${encodeURIComponent(value)}`,
      undefined,
      false,
      signal
    );
  }

  async label(target: AccountTarget, code: string, parent: AbortSignal) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(this.timeoutMs)]);
    const answer = await this.call(target, 'a5/gen-token', { order_codes: [code] }, false, signal);
    if (answer.kind !== 'OK') return answer;
    const token = record(answer.data).token;
    if (typeof token !== 'string' || !token || token.length > 2048) return unknown;
    try {
      const res = await this.send(
        this.origin + '/a5/public-api/printA5?token=' + encodeURIComponent(token),
        { method: 'GET', redirect: 'error', signal }
      );
      const pdf = res.ok ? await printDocument(res, code, signal) : null;
      return pdf
        ? {
            kind: 'SUCCEEDED',
            format: 'PDF',
            tracking_code: code,
            content_base64: pdf.toString('base64'),
          }
        : unknown;
    } catch {
      return unknown;
    }
  }
}
