import type { CarrierCodeEnum } from '@prisma/client';
import type { GhnPickupAddress } from '../ghn/ghn-quoted-pickup';
import { isUuid } from '../orders/order-input';
import {
  type NormalizedQuote,
  normalizeCarrierQuote,
} from '../quote-normalization/quote-normalizer';
import { QuoteShapeError, readCode, readRecord } from '../quote-normalization/quote-wire';
import { canonicalJson, EvidenceError, readEvidenceBody, sha256Hex } from './quote-evidence';

const CAPTURE_KEY = /^[\x21-\x7E]{1,128}$/;
const ADAPTER_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+@-]{0,63}$/;
const EXCHANGE_KEYS = ['request_body', 'response_body', 'adapter_version', 'received_at_ms'];

/** What the selection step hands over when the shop chooses one carrier option (D2). */
export interface QuoteSnapshotInput {
  merchant_id: string;
  actor_user_id: string;
  order_id: string;
  carrier_account_id: string;
  capture_key: string;
  draft_input_sha256?: string;
  pickup_address?: GhnPickupAddress;
  leadtime?: unknown;
  /** Server-generated request id; kept only when it is a UUID (D7). */
  correlation_id?: string;
  /** The exact carrier exchange the adapter observed (D4). */
  exchange: unknown;
  /** The adapter option the shop chose, in the FEAT-QTE-02 D2 shape (untrusted). */
  option: unknown;
}

export type SnapshotRejection =
  | 'INVALID_INPUT'
  | 'INVALID_RESPONSE'
  | 'EVIDENCE_REJECTED'
  | 'QUOTE_EXPIRED';

/** Everything stored for one snapshot except the account's carrier code, read in the tx. */
export interface QuoteSnapshotDraft {
  readonly merchant_id: string;
  readonly order_id: string;
  readonly carrier_account_id: string;
  readonly capture_key: string;
  readonly content_sha256: string;
  readonly request_body: string;
  readonly request_sha256: string;
  readonly response_body: string;
  readonly response_sha256: string;
  readonly normalized: NormalizedQuote;
  readonly leadtime_evidence?: ReturnType<typeof readExchange>;
  readonly leadtime_received_at?: Date;
  readonly adapter_version: string;
  readonly captured_by: string;
  readonly correlation_id: string | null;
}

export type QuoteSnapshotBuild =
  | { readonly ok: true; readonly draft: QuoteSnapshotDraft }
  | { readonly ok: false; readonly reason_code: SnapshotRejection; readonly field: string };

class InputError extends Error {
  constructor(readonly field: string) {
    super('INVALID_INPUT');
  }
}

function uuid(value: unknown, field: string): string {
  if (!isUuid(value)) throw new InputError(field);
  return value.toLowerCase();
}

function reject(reason_code: SnapshotRejection, field: string): QuoteSnapshotBuild {
  return Object.freeze({ ok: false, reason_code, field });
}

function readExchange(value: unknown, nowMs: number) {
  const fields = readRecord(value, 'exchange', EXCHANGE_KEYS);
  const request = readEvidenceBody(fields.get('request_body'), 'exchange.request_body');
  const response = readEvidenceBody(fields.get('response_body'), 'exchange.response_body');
  const adapterVersion = readCode(
    fields.get('adapter_version'),
    'exchange.adapter_version',
    ADAPTER_VERSION
  );
  const receivedAtMs = fields.get('received_at_ms');
  // A receipt in the future would stretch the platform expiry; one before 2000 is not a clock.
  if (!Number.isSafeInteger(receivedAtMs) || (receivedAtMs as number) < 946_684_800_000) {
    throw new InputError('exchange.received_at_ms');
  }
  if ((receivedAtMs as number) > nowMs) throw new InputError('exchange.received_at_ms');
  return { request, response, adapterVersion, receivedAtMs: receivedAtMs as number };
}

function build(input: QuoteSnapshotInput, nowMs: number): QuoteSnapshotBuild {
  const merchantId = uuid(input.merchant_id, 'merchant_id');
  const actor = uuid(input.actor_user_id, 'actor_user_id');
  const orderId = uuid(input.order_id, 'order_id');
  const accountId = uuid(input.carrier_account_id, 'carrier_account_id');
  if (typeof input.capture_key !== 'string' || !CAPTURE_KEY.test(input.capture_key)) {
    throw new InputError('capture_key');
  }
  const exchange = readExchange(input.exchange, nowMs);
  const leadtime = input.leadtime === undefined ? undefined : readExchange(input.leadtime, nowMs);
  const normalization = normalizeCarrierQuote(input.option, {
    receivedAtMs: exchange.receivedAtMs,
  });
  if (!normalization.ok) return reject('INVALID_RESPONSE', `option.${normalization.field}`);
  const quote = normalization.quote;
  const content = {
    order_id: orderId,
    carrier_account_id: accountId,
    request_sha256: exchange.request.sha256,
    response_sha256: exchange.response.sha256,
    adapter_version: exchange.adapterVersion,
    normalized: quote,
    ...(leadtime && { leadtime }),
    ...(input.draft_input_sha256 && { draft_input_sha256: input.draft_input_sha256 }),
  };
  return Object.freeze({
    ok: true,
    draft: Object.freeze({
      merchant_id: merchantId,
      order_id: orderId,
      carrier_account_id: accountId,
      capture_key: input.capture_key,
      content_sha256: sha256Hex(canonicalJson(content)),
      request_body: exchange.request.body,
      request_sha256: exchange.request.sha256,
      response_body: exchange.response.body,
      response_sha256: exchange.response.sha256,
      normalized: quote,
      ...(leadtime && {
        leadtime_evidence: leadtime,
        leadtime_received_at: new Date(leadtime.receivedAtMs),
      }),
      adapter_version: exchange.adapterVersion,
      captured_by: actor,
      correlation_id: isUuid(input.correlation_id) ? input.correlation_id.toLowerCase() : null,
    }),
  });
}

/**
 * FEAT-QTE-03: checks one chosen quote and its carrier exchange and prepares the immutable
 * snapshot. The normalized view is recomputed here from the adapter option (never taken from the
 * caller), and failures name a field only, never a value. Expiry is decided by the service after
 * a replay check, so a retried capture still returns its stored snapshot.
 */
export function buildQuoteSnapshot(input: QuoteSnapshotInput, nowMs: number): QuoteSnapshotBuild {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new TypeError('nowMs must be a non-negative integer epoch');
  }
  try {
    return build(input, nowMs);
  } catch (error) {
    if (error instanceof InputError) return reject('INVALID_INPUT', error.field);
    if (error instanceof QuoteShapeError) return reject('INVALID_INPUT', error.field);
    if (error instanceof EvidenceError) return reject('EVIDENCE_REJECTED', error.field);
    throw error;
  }
}

/** The stored row shape this module reads back (Prisma QuoteSnapshot subset). */
export interface QuoteSnapshotRow {
  id: string;
  order_id: string;
  carrier_account_id: string;
  carrier_code: CarrierCodeEnum;
  service_code: string;
  request_body: string;
  request_sha256: string;
  response_body: string;
  response_sha256: string;
  normalized: unknown;
  total_payable_vnd: bigint;
  fee_catalog_revision: string;
  adapter_version: string;
  received_at: Date;
  expires_at: Date;
  expiry_source: string;
  captured_by: string;
  captured_at: Date;
  leadtime_received_at?: Date | null;
}
