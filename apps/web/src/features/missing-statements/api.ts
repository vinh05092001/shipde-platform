import type { MissingStatementItem } from '@shipde/contracts';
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
];

/** D17: how a read failed. `unknown` covers no answer, 400, 5xx other than 503 and off-contract. */
export type ListFailure = 'expired' | 'forbidden' | 'busy' | 'unknown';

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

/**
 * GET listMissingStatements for one page. `onStatus` sees the status line before the body is
 * read, so a 401 signs out even if the body is slow or broken. An abort is rethrown.
 */
export async function fetchMissingStatements(
  token: string,
  page: number,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<ListPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/missing-statements?${query}`, {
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
  const decoded = res.status === 200 ? decodeList(body, page) : null;
  if (!decoded)
    throw res.status === 200 ? new ListError('unknown', cid) : failureOf(res.status, cid);
  return decoded;
}
