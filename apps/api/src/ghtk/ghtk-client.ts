import { ghtkOrigin, GHTK_PRODUCTION } from '@shipde/config';
import type { CarrierProbe, ProbeInput, ProbeOutcome } from '../carrier-accounts/carrier-probe';
import type { AccountTarget, OpenCredentials } from '../ghn/ghn-credentials';
import { expired, record, unknown, unsupported } from '../ghn/ghn-client';
import { MAX_LABEL_BYTES, type CarrierLabelRequest } from '../labels/label-carrier-gateway';
import type { CarrierCancelRequest } from '../shipment-cancel/cancel-gateway';
import {
  WAYBILL,
  type CarrierCreateRequest,
  type CarrierLookupRequest,
} from '../shipment-create/carrier-create-gateway';
import { boundedBytes, boundedText } from '../tracking-poll/ghn-tracking-answer';
import { authRefusalDetails } from '../quotes/quote-refusal';
import {
  feeExchange,
  feeRefusalMessage,
  isFeeTokenRefusal,
  validFeeJson,
} from './ghtk-fee-evidence';
import { ghtkOrder, matchesGhtkFeeRoute } from './ghtk-order';

const unavailable = { kind: 'NOT_SENT', failure_code: 'CARRIER_UNAVAILABLE' } as const;
const rejected = { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' } as const;
const auth = { kind: 'REJECTED', failure_code: 'CARRIER_AUTH_REQUIRED' } as const;

const unresolved = { kind: 'UNKNOWN' } as const;
const lookupUnsupported = { kind: 'UNSUPPORTED' } as const;
const quoteExpired = (expiresAt?: number) => expiresAt !== undefined && Date.now() >= expiresAt;
/**
 * FEAT-CAR-10 D7 applied to GHTK: structured `error.code` values that prove the request was refused
 * without effect. The list is an allowlist on purpose and starts empty: GHTK's free-text `message`
 * can carry a timeout, so no wording is trusted. Sandbox evidence may add a code, never a pattern.
 */
const DEFINITIVE: ReadonlySet<string> = new Set<string>();
const validLabel = (label: unknown): label is string =>
  typeof label === 'string' && WAYBILL.test(label);
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type JsonReply = {
  kind: 'JSON';
  status: number;
  envelope: Record<string, unknown>;
  exchange?: { request_body: string; response_body: string; received_at_ms: number };
};
type PdfReply = { kind: 'PDF'; bytes: Buffer };

export class GhtkClient implements CarrierProbe {
  private readonly origin: string;
  readonly environment: string;
  readonly configurationError?: string;

  constructor(
    base: string | undefined,
    private readonly source: string | undefined,
    private readonly credentials: OpenCredentials,
    private readonly send: Fetch = (url, init) => fetch(url, init),
    private readonly timeoutMs = 7000
  ) {
    const origin = ghtkOrigin(base);
    if (!origin) throw new Error('Invalid GHTK_API_BASE_URL');
    this.origin = origin;
    this.environment = origin === GHTK_PRODUCTION ? 'production' : 'sandbox';
    if (!source?.trim())
      this.configurationError = 'Chưa cấu hình mã đối tác GHTK của nền tảng (GHTK_CLIENT_SOURCE)';
  }

  canProbe(environment: string) {
    return !this.configurationError && environment === this.environment;
  }

  private headers(token: string) {
    return new Headers({ Token: token, 'X-Client-Source': this.source! });
  }

  private fetch(
    path: string,
    headers: Headers,
    method: string,
    signal: AbortSignal,
    body?: unknown
  ) {
    signal.throwIfAborted();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return this.send(this.origin + path, {
      method,
      signal,
      redirect: 'error',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async probe(input: ProbeInput, parent: AbortSignal): Promise<ProbeOutcome> {
    if (!this.canProbe(input.environment)) return { kind: 'UNAVAILABLE' };
    const signal = AbortSignal.any([parent, AbortSignal.timeout(this.timeoutMs)]);
    try {
      const res = await this.fetch(
        '/services/authenticated',
        this.headers(input.token),
        'GET',
        signal
      );
      if (res.status !== 200) {
        await res.body?.cancel();
        if (res.status === 401 || res.status === 403) return { kind: 'REJECTED' };
        return { kind: res.status === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE' };
      }
      const text = await boundedText(res);
      // An empty or unconfirmed body proves nothing; it keeps the account state (D4).
      if (text && record(JSON.parse(text)).success === true) return { kind: 'TOKEN_AUTHENTICATED' };
      return { kind: 'INVALID_RESPONSE' };
    } catch {
      return { kind: signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE' };
    }
  }

  private async request(
    target: AccountTarget,
    path: string,
    options: {
      mutation?: boolean;
      body?: unknown;
      signal?: AbortSignal;
      pdf?: boolean;
      quoteQueryEvidence?: string;
      quoteExpiresAt?: number;
      capability?: 'LOOKUP_BY_CLIENT_REF' | 'TRACKING_POLL' | 'QUOTE';
    } = {}
  ) {
    if (this.configurationError) return { ...unavailable, reason: this.configurationError };
    if (target.carrier_code !== 'GHTK' || target.environment !== this.environment)
      return unsupported;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
      const account = await this.credentials(target, !!options.mutation, options.capability);
      if (!account) return unavailable;
      if ('kind' in account) return account;
      if (quoteExpired(options.quoteExpiresAt)) return expired;
      const headers = this.headers(account.token);
      const privateValues = [
        ...new Set(
          [account.token, this.source, headers.get('Token'), headers.get('X-Client-Source')].filter(
            (value): value is string => !!value
          )
        ),
      ];
      const res = await this.fetch(
        path,
        headers,
        options.mutation ? 'POST' : 'GET',
        signal,
        options.body
      );
      signal.throwIfAborted();
      if (res.status === 401 || res.status === 403) {
        if (options.capability === 'QUOTE')
          return {
            ...auth,
            ...(await authRefusalDetails(res, 'message', privateValues, feeRefusalMessage)),
          };
        await res.body?.cancel();
        // Review 2f46: once a create or cancel is sent, a bare 401/403 proves nothing about its
        // effect (J&T maps it the same way), so it reconciles instead of releasing the booking.
        return options.mutation ? unknown : auth;
      }
      if (options.pdf && res.status === 200) {
        const bytes = await boundedBytes(res, MAX_LABEL_BYTES);
        return bytes &&
          bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) &&
          !bytes.includes(account.token)
          ? ({ kind: 'PDF', bytes } as PdfReply)
          : unknown;
      }
      if (![200, 201, 400, 409, 422].includes(res.status)) {
        await res.body?.cancel();
        return unknown;
      }
      const text = await boundedText(res);
      if (!text) return unknown;
      signal.throwIfAborted();
      const received_at_ms = Date.now();
      if (options.capability === 'QUOTE' && !validFeeJson(text)) return unknown;
      const envelope = record(JSON.parse(text));
      const capture = options.quoteQueryEvidence;
      const exchange =
        capture !== undefined &&
        feeExchange(capture, text, envelope, received_at_ms, privateValues);
      if (options.capability === 'QUOTE') {
        const fee = record(envelope.fee);
        const message = feeRefusalMessage(envelope.message, privateValues);
        // Recognize only definite refusal text before sanitization; never emit the raw text.
        if (
          capture !== undefined &&
          envelope.success === false &&
          isFeeTokenRefusal(envelope.message)
        )
          return { ...auth, ...(message && { refusal_message: message }) };
        envelope.message = message;
        fee.reason = feeRefusalMessage(fee.reason, privateValues);
      } else if (JSON.stringify(envelope).includes(account.token)) return unknown;
      return {
        kind: 'JSON',
        status: res.status,
        envelope,
        ...(exchange && { exchange }),
      } as JsonReply;
    } catch {
      return unknown;
    }
  }

  quoteFee(target: AccountTarget, query: URLSearchParams, signal: AbortSignal, capture = false) {
    const encoded = query.toString();
    return this.request(target, '/services/shipment/fee?' + encoded, {
      ...(capture && { quoteQueryEvidence: encoded }),
      capability: 'QUOTE',
      signal,
    });
  }

  async create(request: CarrierCreateRequest) {
    const quoteExpiresAt = request.selected_quote?.expires_at_ms;
    if (quoteExpired(quoteExpiresAt)) return expired;
    if (this.configurationError) return { ...unavailable, reason: this.configurationError };
    const body = ghtkOrder(request);
    if (!body) return unsupported;
    if (
      request.selected_quote &&
      !matchesGhtkFeeRoute(request.selected_quote.ghtk_fee_request_body, body.order)
    )
      return { kind: 'NOT_SENT', failure_code: 'QUOTE_ROUTE_UNSUPPORTED' } as const;
    const reply = await this.request(request, '/services/shipment/order', {
      mutation: true,
      body,
      quoteExpiresAt,
    });
    if (reply.kind !== 'JSON') return reply;
    const { envelope, status } = reply;
    const error = record(envelope.error);
    const duplicate = envelope.success === false && error.code === 'ORDER_ID_EXIST';
    const order = record(envelope.order);
    // FEAT-CAR-10 D8: an echoed reference that is not ours may name another order's label. Every
    // echo must be ours; a duplicate also needs at least one, since the label is another reply's.
    const echoes = [envelope, error, order]
      .filter((part) => Object.hasOwn(part, 'partner_id'))
      .map((part) => part.partner_id);
    if (echoes.some((id) => typeof id !== 'string' || !id || id !== request.client_reference))
      return unknown;
    if (duplicate && !echoes.length) return unknown;
    const label = duplicate ? error.ghtk_label : order.label;
    if (duplicate || (status < 300 && envelope.success === true))
      return validLabel(label) ? { kind: 'SUCCEEDED', waybill_code: label } : unknown;
    return rejection(envelope);
  }

  async cancel(request: CarrierCancelRequest, signal: AbortSignal) {
    if (!validLabel(request.tracking_code)) return unsupported;
    const reply = await this.request(
      request,
      '/services/shipment/cancel/' + encodeURIComponent(request.tracking_code),
      { mutation: true, signal }
    );
    if (reply.kind !== 'JSON') return reply;
    // FEAT-CAR-10 D9 applied to cancel: only GHTK's documented 200 `success: true` is final.
    if (reply.status === 200 && reply.envelope.success === true) return { kind: 'SUCCEEDED' };
    return rejection(reply.envelope);
  }

  private async readOrder(
    target: AccountTarget,
    key: string,
    byReference: boolean,
    signal?: AbortSignal
  ) {
    if (!validLabel(key)) return null;
    const id = (byReference ? 'partner_id:' : '') + encodeURIComponent(key);
    // Review 2f46: a waybill read is tracking, so it passes the account's TRACKING_POLL check.
    const reply = await this.request(target, '/services/shipment/v2/' + id, {
      signal,
      capability: byReference ? 'LOOKUP_BY_CLIENT_REF' : 'TRACKING_POLL',
    });
    // FEAT-CAR-10 D10: a read the account can never make (no lookup capability, other carrier or
    // environment) is UNSUPPORTED so the command goes to MANUAL instead of waiting.
    if (reply.kind === 'NOT_SENT' && reply.failure_code === 'CARRIER_UNSUPPORTED')
      return 'UNSUPPORTED' as const;
    if (reply.kind !== 'JSON' || reply.status >= 300 || reply.envelope.success !== true)
      return null;
    return record(reply.envelope.order);
  }

  async lookupCreate(request: CarrierLookupRequest) {
    const order = await this.readOrder(request, request.client_reference, true);
    if (order === 'UNSUPPORTED') return lookupUnsupported;
    return order?.partner_id === request.client_reference && validLabel(order.label_id)
      ? { kind: 'FOUND', waybill_code: order.label_id }
      : unresolved;
  }

  async status(request: CarrierLabelRequest, signal: AbortSignal) {
    const order = await this.readOrder(request, request.tracking_code, false, signal);
    if (order === 'UNSUPPORTED') return lookupUnsupported;
    if (!order || order.label_id !== request.tracking_code) return unresolved;
    if (typeof order.status !== 'number' && typeof order.status !== 'string') return unresolved;
    const status = String(order.status);
    // Shipment states from the GHTK status table. Informational shipper reports cannot settle a command.
    if (!/^(?:-1|[1-9]|1[0-3]|2[01])$/.test(status)) return unresolved;
    return { kind: 'FOUND', tracking_code: request.tracking_code, status: Number(status) } as const;
  }

  async lookupCancel(request: CarrierCancelRequest, signal: AbortSignal) {
    const state = await this.status(request, signal);
    if (state.kind === 'UNSUPPORTED') return lookupUnsupported;
    if (state.kind !== 'FOUND') return unresolved;
    return state.status === -1 ? { kind: 'CANCELLED' } : { kind: 'ACTIVE' };
  }

  async label(request: CarrierLabelRequest, signal: AbortSignal) {
    if (!validLabel(request.tracking_code)) return unsupported;
    const reply = await this.request(
      request,
      '/services/label/' + encodeURIComponent(request.tracking_code),
      { pdf: true, signal }
    );
    return reply.kind === 'PDF'
      ? {
          kind: 'SUCCEEDED',
          tracking_code: request.tracking_code,
          format: 'PDF',
          content_base64: reply.bytes.toString('base64'),
        }
      : reply.kind === 'JSON'
        ? unknown
        : reply;
  }
}

function rejection(envelope: Record<string, unknown>) {
  if (envelope.success !== false) return unknown;
  // Only a listed structured refusal can settle the command; anything else reconciles.
  const code = record(envelope.error).code;
  return typeof code === 'string' && DEFINITIVE.has(code) ? rejected : unknown;
}
