import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CodDashboard, PickupRequest, ShipmentListItem } from '@shipde/contracts';
import { fetchCodDashboard, queryFromSearch } from '@/features/cod-dashboard/cod-dashboard-api';
import { CodLedgerApiError } from '@/features/cod-ledger/cod-ledger-api';
import { listRequests, PickupListError } from '@/features/pickup-requests/pickup-list-api';
import { decodeShipmentPage } from '@/features/shipment-list/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 20_000;

/**
 * D22: the extra reads of the overview and the permission each needs. Each one is the existing
 * list or dashboard read of its own screen, sent only when the live shell permissions hold it, so
 * a role without it sees no card, no request and no 403.
 */
export const LATEST_SHIPMENTS_PERMISSION = 'shipment:track_exceptions';
export const PICKUPS_PERMISSION = 'shipment:print_handover';
export const COD_PERMISSION = 'reconciliation:run_review_audit';
/** D22: the "Vận đơn mới nhất" card shows the five newest shipments. */
export const LATEST_SHIPMENTS_LIMIT = 5;

/** A refused or expired read hides its card (`hidden`); anything else may be retried. */
export class ExtraReadError extends Error {
  constructor(readonly hidden: boolean) {
    super(hidden ? 'hidden' : 'unavailable');
    this.name = 'ExtraReadError';
  }
}

const hiddenStatus = (status: number) => status === 401 || status === 403;

/** GET /api/v1/shipments?limit=5: the shop's newest shipments inside the caller's scope. */
export async function fetchLatestShipments(
  token: string,
  signal: AbortSignal
): Promise<ShipmentListItem[]> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/shipments?limit=${LATEST_SHIPMENTS_LIMIT}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ExtraReadError(false);
  }
  if (hiddenStatus(res.status)) throw new ExtraReadError(true);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const page = res.status === 200 ? decodeShipmentPage(body) : null;
  if (!page || page.items.length > LATEST_SHIPMENTS_LIMIT) throw new ExtraReadError(false);
  return page.items;
}

export interface PickupsDue {
  /** Requests still waiting for handover on the business day, earliest window first. */
  items: PickupRequest[];
  /** True when the first page did not hold them all. */
  more: boolean;
}

/** listPickupRequests for the business day, status REQUESTED (not handed over, not cancelled). */
export async function fetchPickupsDue(
  token: string,
  businessDate: string,
  signal: AbortSignal
): Promise<PickupsDue> {
  try {
    const page = await listRequests(
      { token, signal, onExpired: () => undefined },
      { date: businessDate, status: 'REQUESTED' },
      null
    );
    const items = [...page.items].sort((a, b) => a.window_start.localeCompare(b.window_start));
    return { items, more: page.nextCursor !== null };
  } catch (error) {
    if (signal.aborted) throw error;
    const kind = error instanceof PickupListError ? error.kind : 'unavailable';
    throw new ExtraReadError(kind === 'expired' || kind === 'forbidden');
  }
}

export interface CodMismatch {
  from: string;
  to: string;
  short: number;
  over: number;
  multiple: number;
  /** Net carrier-reported minus expected COD over the reported shipments, integer VND. */
  differenceVnd: number;
}

const stateCount = (dashboard: CodDashboard, state: string) =>
  dashboard.states.find((s) => s.state === state)?.shipment_count ?? 0;

/** The Batch/COD dashboard over its default window (no query), reduced to what needs a check. */
export async function fetchCodMismatch(token: string, signal: AbortSignal): Promise<CodMismatch> {
  try {
    const { dashboard } = await fetchCodDashboard(token, queryFromSearch(''), signal);
    return {
      from: dashboard.from,
      to: dashboard.to,
      short: stateCount(dashboard, 'SHORT'),
      over: stateCount(dashboard, 'OVER'),
      multiple: stateCount(dashboard, 'MULTIPLE_STATEMENTS'),
      differenceVnd: dashboard.totals.difference_vnd,
    };
  } catch (error) {
    if (signal.aborted) throw error;
    const kind = error instanceof CodLedgerApiError ? error.kind : 'unavailable';
    throw new ExtraReadError(
      kind === 'session' || kind === 'stale-session' || kind === 'forbidden'
    );
  }
}
