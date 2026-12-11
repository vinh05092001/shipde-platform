import { sessionFetch as fetch } from '@/lib/session-transport';
import type { StatementWaybillMatchLine, StatementWaybillMatchLinePage } from '@shipde/contracts';
import {
  API_BASE,
  CLIENT_TIMEOUT_MS,
  correlationOf,
  failureOf,
  hasExactly,
  isUuid,
  MatchError,
} from './api';

type Line = StatementWaybillMatchLine;

const PAGE_KEYS = ['import_id', 'carrier_account_id', 'items', 'next_cursor'];
const LINE_KEYS = [
  'row_number',
  'waybill',
  'rule',
  'status',
  'reason',
  'shipment_id',
  'shipment_in_scope',
];
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
const RULES = new Set(['PRIMARY_EXACT', 'SECONDARY_EXACT']);
/** D9: the reasons each status admits (the A2 CHECK constraint). */
const REASONS: Record<string, readonly (string | null)[]> = {
  MATCHED: [null],
  NO_MATCH: ['NO_CANDIDATE', 'NO_SOURCE_ORDER_ID'],
  AMBIGUOUS: ['AMBIGUOUS_CANDIDATES'],
};

/** One closed item: a MATCHED line names its shipment or says it is out of scope; others name none. */
function isLine(v: unknown): v is Line {
  if (!hasExactly(v, LINE_KEYS)) return false;
  const reasons = typeof v.status === 'string' ? REASONS[v.status] : undefined;
  if (!reasons || !reasons.includes(v.reason as string | null)) return false;
  if (typeof v.rule !== 'string' || !RULES.has(v.rule)) return false;
  if (typeof v.waybill !== 'string' || !v.waybill) return false;
  if (!Number.isSafeInteger(v.row_number) || (v.row_number as number) < 1) return false;
  if (v.status !== 'MATCHED') return v.shipment_id === null && v.shipment_in_scope === true;
  return v.shipment_in_scope === true
    ? isUuid(v.shipment_id)
    : v.shipment_in_scope === false && v.shipment_id === null;
}

/**
 * StatementWaybillMatchLineResponse, closed, for exactly the import that was sent (D22): rows
 * strictly ascending and after `after` (the last row already shown), and no cursor on an empty page.
 */
export function decodeLines(
  body: unknown,
  importId: string,
  after: number
): StatementWaybillMatchLinePage | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const d = body.data;
  if (!hasExactly(d, PAGE_KEYS) || !Array.isArray(d.items) || d.items.length > 100) return null;
  if (!isUuid(d.import_id) || d.import_id.toLowerCase() !== importId.toLowerCase()) return null;
  if (!isUuid(d.carrier_account_id)) return null;
  let last = after;
  for (const item of d.items as unknown[]) {
    if (!isLine(item) || item.row_number <= last) return null;
    last = item.row_number;
  }
  const cursor = d.next_cursor;
  if (cursor !== null && (typeof cursor !== 'string' || !CURSOR.test(cursor) || !d.items.length))
    return null;
  return d as unknown as StatementWaybillMatchLinePage;
}

/**
 * GET listCarrierStatementWaybillMatches, one page. `onStatus` sees the status line before the
 * body is read, so a 401 signs out even if the body is slow or broken. An abort is rethrown.
 */
export async function fetchMatchLines(
  token: string,
  importId: string,
  page: { cursor: string | null; after: number },
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<StatementWaybillMatchLinePage> {
  const query = page.cursor ? `?cursor=${encodeURIComponent(page.cursor)}` : '';
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/waybill-matches${query}`,
      {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new MatchError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  const lines = res.status === 200 ? decodeLines(body, importId, page.after) : null;
  if (!lines)
    throw res.status === 200 ? new MatchError('unknown', cid) : failureOf(res.status, body, cid);
  return lines;
}
