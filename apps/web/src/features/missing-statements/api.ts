import { sessionFetch as fetch } from '@/lib/session-transport';
import type { MissingStatementHistoryEntry, MissingStatementItem } from '@shipde/contracts';
import { parseDateTime } from '../shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 30_000;
/** D14: the largest page A2 allows, so the counts cover as many waybills per read as possible. */
export const PAGE_SIZE = 200;

export type MissingState = MissingStatementItem['state'];
export type MissingReason = NonNullable<MissingStatementItem['reason_code']>;
export const MISSING_STATES: readonly MissingState[] = [
  'OVERDUE_MISSING_COD_SUSPECTED',
  'BATCH_CLOSED_WAITING_TRANSFER',
  'ELIGIBLE_WAITING_BATCH',
  'NOT_ELIGIBLE',
  'VALID_EXCLUSION',
  'DATA_INCOMPLETE',
];
const REASONS: readonly MissingReason[] = [
  'NO_DELIVERY_TIME',
  'NO_SETTLEMENT_POLICY',
  'INVALID_SETTLEMENT_POLICY',
  'NO_BATCH_CLOSE',
  'NO_LOCKED_REMITTANCE',
];

/** D17: how a read failed. `unknown` covers no answer, 400, 5xx other than 503 and off-contract. */
export type ListFailure = 'expired' | 'forbidden' | 'busy' | 'unknown' | 'unavailable';

/** Carries a kind and a lookup code only; server text is never shown. */
export class ListError extends Error {
  constructor(
    readonly kind: ListFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'ListError';
  }
}

export interface ListPage {
  items: MissingStatementItem[];
  page: number;
  hasMore: boolean;
  correlationId: string;
}

type Json = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ITEM_KEYS = [
  'shipment_id',
  'tracking_code',
  'carrier_account_id',
  'delivered_at',
  'state',
  'reason_code',
  'policy_version_id',
  'milestones',
];
const META_KEYS = ['correlation_id', 'page', 'page_size', 'has_more'];
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const includes = <T>(list: readonly T[], v: unknown): v is T => list.includes(v as T);

/** Milestones A ≤ B ≤ C as strict RFC 3339 instants (D16). */
function validMilestones(v: unknown): boolean {
  if (!hasExactly(v, ['a', 'b', 'c'])) return false;
  const [a, b, c] = [v.a, v.b, v.c].map(parseDateTime);
  return a !== null && b !== null && c !== null && a <= b && b <= c;
}

/** One MissingStatementItem, closed; DATA_INCOMPLETE and the timed states are told apart (D16). */
export function validItem(v: unknown): v is MissingStatementItem {
  if (!hasExactly(v, ITEM_KEYS)) return false;
  const base =
    isUuid(v.shipment_id) &&
    typeof v.tracking_code === 'string' &&
    v.tracking_code.trim() !== '' &&
    isUuid(v.carrier_account_id) &&
    (v.delivered_at === null || parseDateTime(v.delivered_at) !== null) &&
    includes(MISSING_STATES, v.state);
  if (!base) return false;
  if (v.state === 'DATA_INCOMPLETE')
    return (
      includes(REASONS, v.reason_code) &&
      v.milestones === null &&
      (v.policy_version_id === null || isUuid(v.policy_version_id))
    );
  return (
    v.reason_code === null &&
    v.delivered_at !== null &&
    isUuid(v.policy_version_id) &&
    validMilestones(v.milestones)
  );
}

/** MissingStatementListResponse for exactly the page that was asked, or null (D16). */
export function decodeList(body: unknown, page: number): ListPage | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, META_KEYS)) return null;
  const { meta, data } = body;
  const valid =
    typeof meta.correlation_id === 'string' &&
    meta.page === page &&
    Number.isSafeInteger(meta.page_size) &&
    (meta.page_size as number) >= 1 &&
    (meta.page_size as number) <= PAGE_SIZE &&
    typeof meta.has_more === 'boolean' &&
    Array.isArray(data) &&
    data.length <= (meta.page_size as number) &&
    data.every(validItem);
  if (!valid) return null;
  return {
    items: data as MissingStatementItem[],
    page,
    hasMore: meta.has_more as boolean,
    correlationId: meta.correlation_id as string,
  };
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** The failure kind of a non-success answer (D17). */
export function failureOf(status: number, cid: string | null): ListError {
  if (status === 401) return new ListError('expired', cid);
  if (status === 403) return new ListError('forbidden', cid);
  if (status === 503) return new ListError('busy', cid);
  return new ListError('unknown', cid);
}

/** Report the status before reading the response body. Abort remains distinguishable from network failure. */
async function getJson(
  path: string,
  token: string,
  onStatus: (status: number) => void,
  signal: AbortSignal
) {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ListError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  return { res, body, cid };
}

export async function fetchMissingStatements(
  token: string,
  page: number,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<ListPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  const { res, body, cid } = await getJson(
    '/api/v1/missing-statements?' + query,
    token,
    onStatus,
    signal
  );
  const decoded = res.status === 200 ? decodeList(body, page) : null;
  if (!decoded)
    throw res.status === 200 ? new ListError('unknown', cid) : failureOf(res.status, cid);
  return decoded;
}

export interface HistoryPage {
  items: MissingStatementHistoryEntry[];
  nextBefore: number | null;
  correlationId: string;
}

export const HISTORY_PAGE_SIZE = 50;
const HISTORY_SEQUENCE_MAX = 2_147_483_647;
const HISTORY_KEYS = [
  'sequence',
  'evaluated_at',
  'outcome',
  'reason_code',
  'policy_version_id',
  'milestone_a',
  'milestone_b',
  'milestone_c',
  'delivered_at',
  'has_statement_line',
  'valid_exclusion',
  'causes',
];
const CAUSES: readonly MissingStatementHistoryEntry['causes'][number][] = [
  'INITIAL',
  'TIME',
  'DATA',
  'POLICY',
];
const isSequence = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= HISTORY_SEQUENCE_MAX;

function validHistoryMilestones(v: Json): boolean {
  const values = [v.milestone_a, v.milestone_b, v.milestone_c];
  const allNull = values.every((at) => at === null);
  if (allNull) return true;
  if (values.some((at) => at === null)) return false;
  const [a, b, c] = values.map(parseDateTime);
  return a !== null && b !== null && c !== null && a <= b && b <= c;
}

function validEvaluation(v: unknown): v is MissingStatementHistoryEntry {
  return (
    hasExactly(v, HISTORY_KEYS) &&
    isSequence(v.sequence) &&
    parseDateTime(v.evaluated_at) !== null &&
    (v.outcome === 'STATEMENT_RECEIVED' ||
      v.outcome === 'SHIPMENT_NOT_DELIVERED' ||
      includes(MISSING_STATES, v.outcome)) &&
    (v.reason_code === null || includes(REASONS, v.reason_code)) &&
    (v.outcome !== 'SHIPMENT_NOT_DELIVERED' ||
      (v.reason_code === null && v.milestone_a === null)) &&
    (v.policy_version_id === null ||
      (typeof v.policy_version_id === 'string' &&
        v.policy_version_id.length >= 1 &&
        v.policy_version_id.length <= 128)) &&
    validHistoryMilestones(v) &&
    (v.delivered_at === null || parseDateTime(v.delivered_at) !== null) &&
    typeof v.has_statement_line === 'boolean' &&
    typeof v.valid_exclusion === 'boolean' &&
    Array.isArray(v.causes) &&
    v.causes.length >= 1 &&
    v.causes.length <= 3 &&
    new Set(v.causes).size === v.causes.length &&
    v.causes.every((cause) => includes(CAUSES, cause))
  );
}

/** MissingStatementHistoryResponse strictly bound to the requested shipmentId and cursor (D14). */
export function decodeHistory(
  body: unknown,
  shipmentId: string,
  before: number | null
): HistoryPage | null {
  if (!hasExactly(body, ['data', 'meta']) || !isRecord(body.meta)) return null;
  const { data, meta } = body;
  if (
    typeof meta.correlation_id !== 'string' ||
    !SAFE_ID.test(meta.correlation_id) ||
    !hasExactly(data, ['shipment_id', 'items', 'next_before_sequence']) ||
    data.shipment_id !== shipmentId ||
    !Array.isArray(data.items) ||
    data.items.length > HISTORY_PAGE_SIZE ||
    !data.items.every(validEvaluation)
  )
    return null;

  const { items, next_before_sequence: nextBefore } = data;
  let upper = before ?? HISTORY_SEQUENCE_MAX + 1;
  for (const item of items) {
    if (item.sequence >= upper) return null;
    upper = item.sequence;
  }
  if (
    nextBefore !== null &&
    (items.length !== HISTORY_PAGE_SIZE || nextBefore !== upper || nextBefore < 2)
  )
    return null;
  return { items, nextBefore, correlationId: meta.correlation_id };
}

export async function fetchMissingStatementHistory(
  token: string,
  shipmentId: string,
  before: number | null,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<HistoryPage> {
  const path = '/api/v1/missing-statements/' + encodeURIComponent(shipmentId) + '/history';
  const query = before === null ? '' : '?before_sequence=' + before;
  const { res, body, cid } = await getJson(path + query, token, onStatus, signal);
  if (res.status === 404) throw new ListError('unavailable', cid);
  if (res.status !== 200) throw failureOf(res.status, cid);
  const decoded = decodeHistory(body, shipmentId, before);
  if (!decoded) throw new ListError('unknown', cid);
  return decoded;
}
