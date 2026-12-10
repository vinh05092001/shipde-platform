import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ShipmentWaybillLink, ShipmentWaybillLinkInput } from '@shipde/contracts';
import { isDateTime } from '../shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 20_000;

export type LinkInput = ShipmentWaybillLinkInput;
export type WaybillLink = ShipmentWaybillLink;
export type LinkSource = LinkInput['source'];
export type LinkField = 'carrier_account_id' | 'waybill_code' | 'source';
/**
 * Decided by the answer. Every kind but `unknown` is an answer the API gives before or instead of
 * storing a link; `unknown` (no answer, 5xx, an off-contract body) may have stored it (D10d).
 */
export type LinkFailure =
  | 'invalid'
  | 'expired'
  | 'forbidden'
  | 'not_found'
  | 'version_conflict'
  | 'waybill_taken'
  | 'already_linked'
  | 'not_editable'
  | 'unknown';

export const LINK_SOURCES: readonly LinkSource[] = ['CARRIER_PORTAL', 'MANUAL'];
const LINK_FIELDS: readonly LinkField[] = ['carrier_account_id', 'waybill_code', 'source'];
const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
/** The API's waybill rule (linkShipmentWaybill, D4): checked here as typed, never trimmed. */
const WAYBILL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CONFLICTS: Record<string, LinkFailure> = {
  VERSION_CONFLICT: 'version_conflict',
  WAYBILL_ALREADY_LINKED: 'waybill_taken',
  SHIPMENT_ALREADY_LINKED: 'already_linked',
  SHIPMENT_NOT_EDITABLE: 'not_editable',
};
const BY_STATUS: Record<number, LinkFailure> = {
  400: 'invalid',
  401: 'expired',
  403: 'forbidden',
  404: 'not_found',
};

/** Carries a kind, a lookup code and contract facts only; server text is never shown. */
export class LinkError extends Error {
  constructor(
    readonly kind: LinkFailure,
    readonly correlationId: string | null,
    readonly fields: LinkField[] = [],
    readonly accountNotUsable = false,
    readonly currentVersion: number | null = null
  ) {
    super(kind);
    this.name = 'LinkError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const sameId = (a: unknown, b: string) => isUuid(a) && a.toLowerCase() === b.toLowerCase();

/** Every field the API would refuse, in form order; empty when the link may be sent (D10c). */
export function checkLinkForm(form: { accountId: string; waybill: string; source: string }) {
  const fields: LinkField[] = [];
  if (!isUuid(form.accountId)) fields.push('carrier_account_id');
  if (!WAYBILL.test(form.waybill)) fields.push('waybill_code');
  if (!LINK_SOURCES.some((s) => s === form.source)) fields.push('source');
  return fields;
}

const LINK_KEYS = [
  'shipment_id',
  'draft_id',
  'source_order_id',
  'status',
  'draft_version',
  'carrier_account_id',
  'carrier_code',
  'waybill_code',
  'source',
  'linked_by',
  'linked_at',
];

/** ShipmentWaybillLinkEnvelope, closed, and exactly the link that was sent for this draft. */
export function decodeLink(body: unknown, draftId: string, sent: LinkInput): WaybillLink | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const d = body.data;
  if (!hasExactly(d, LINK_KEYS)) return null;
  const valid =
    isUuid(d.shipment_id) &&
    sameId(d.draft_id, draftId) &&
    isUuid(d.source_order_id) &&
    d.status === 'CREATED' &&
    d.draft_version === sent.version &&
    sameId(d.carrier_account_id, sent.carrier_account_id) &&
    CARRIERS.some((c) => c === d.carrier_code) &&
    d.waybill_code === sent.waybill_code.toUpperCase() &&
    d.source === sent.source &&
    isUuid(d.linked_by) &&
    isDateTime(d.linked_at);
  return valid ? (d as unknown as WaybillLink) : null;
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** The failure facts the form may use: known field names, the 409 code and current_version. */
export function failureOf(status: number, body: unknown, cid: string | null): LinkError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (status === 409) {
    const kind = (typeof error?.code === 'string' && CONFLICTS[error.code]) || 'unknown';
    const current = error?.current_version;
    const version = Number.isSafeInteger(current) && (current as number) >= 1 ? current : null;
    return new LinkError(kind, cid, [], false, version as number | null);
  }
  const kind = BY_STATUS[status] ?? 'unknown';
  if (kind !== 'invalid') return new LinkError(kind, cid);
  const list = (Array.isArray(error?.fields) ? error.fields : []).filter(isRecord);
  const fields = LINK_FIELDS.filter((f) => list.some((e) => e.field === f));
  const notUsable = list.some(
    (e) => e.field === 'carrier_account_id' && e.code === 'ACCOUNT_NOT_USABLE'
  );
  return new LinkError('invalid', cid, fields, notUsable);
}

/**
 * POST linkShipmentWaybill. `onStatus` sees the status line before the body is read, so a 403
 * locks and a 401 signs out even if the body is slow or broken. An abort is rethrown.
 */
export async function linkWaybill(
  token: string,
  draftId: string,
  input: LinkInput,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<{ link: WaybillLink; correlationId: string | null }> {
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/shipment-drafts/${encodeURIComponent(draftId)}/waybill-link`,
      {
        method: 'POST',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new LinkError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  const ok = res.status === 200 || res.status === 201;
  const link = ok ? decodeLink(body, draftId, input) : null;
  if (!link) throw ok ? new LinkError('unknown', cid) : failureOf(res.status, body, cid);
  return { link, correlationId: cid };
}
