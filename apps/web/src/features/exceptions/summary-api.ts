import type { ExceptionSummaryResponse } from '@shipde/contracts';
import {
  API_BASE,
  type OnStatus,
  WorkboxError,
  type WorkboxFilters,
  clientRequestId,
  correlationOf,
  fetchStatusFirst,
  isRecord,
  kindForStatus,
} from './exceptions-api';
import { summaryParams } from './filter-query';
import { STATUS_GROUPS } from './labels';
import { type DenialHandlers, onDenialBody, onStatusLine } from './status-line';
import { isTimestamp } from './timestamp';

export type WorkboxSummary = ExceptionSummaryResponse['data'];

const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
/** A closed object (`additionalProperties: false`) whose keys are exactly `keys`, each a count. */
const counts = (v: unknown, keys: readonly string[]) =>
  isRecord(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((key) => Object.hasOwn(v, key) && count(v[key]));

/**
 * ExceptionSummaryResponse exactly as OpenAPI publishes it (D22): envelope, data and every count
 * object closed; counts are safe integers from 0, so money is never shown rounded.
 */
export function decodeSummary(body: unknown): WorkboxSummary | null {
  if (!isRecord(body) || Object.keys(body).length !== 2) return null;
  const { data, meta } = body;
  if (!isRecord(meta) || Object.keys(meta).length !== 2) return null;
  if (typeof meta.correlation_id !== 'string' || !isTimestamp(meta.evaluated_at)) return null;
  if (!isRecord(data) || Object.keys(data).length !== 4) return null;
  if (!counts(data.status_groups, Object.keys(STATUS_GROUPS))) return null;
  if (!counts(data.due_states, ['OVERDUE', 'DUE_SOON', 'ON_TRACK'])) return null;
  if (!count(data.unassigned) || !count(data.open_cod_total)) return null;
  return data as WorkboxSummary;
}

/** GET /api/v1/exceptions/summary for the applied filters; status-line first like the list. */
export async function fetchSummary(
  token: string,
  filters: WorkboxFilters,
  stale: AbortSignal,
  onStatus: OnStatus,
  fallback: string = clientRequestId()
): Promise<WorkboxSummary> {
  const query = summaryParams(filters).toString();
  let response: Response;
  try {
    response = await fetchStatusFirst(
      `${API_BASE}/api/v1/exceptions/summary${query ? `?${query}` : ''}`,
      token,
      stale,
      onStatus
    );
  } catch {
    throw new WorkboxError('unavailable', fallback);
  }
  const body: unknown = await response.json().catch(() => null);
  const lookup = correlationOf(body, response, fallback);
  if (response.status !== 200) {
    const kind = response.ok ? 'unavailable' : kindForStatus(response.status);
    throw new WorkboxError(kind, lookup.id, lookup.source, response.status);
  }
  const decoded = decodeSummary(body);
  if (!decoded) throw new WorkboxError('unavailable', lookup.id, lookup.source);
  return decoded;
}

/**
 * One summary request with its own request id; its 401 and 403 go to `handlers` exactly like the
 * list's (D9, D10). Any other failure is null: the counts are a guide, the list stays usable.
 * The small answer is always read to the end (never cancelled); the caller drops a stale one.
 */
export function sendSummary(
  token: string,
  filters: WorkboxFilters,
  handlers: DenialHandlers
): Promise<WorkboxSummary | null> {
  const [request, fallback] = [clientRequestId(), clientRequestId()];
  const onStatus = onStatusLine(request, fallback, handlers);
  const never = new AbortController().signal;
  return fetchSummary(token, filters, never, onStatus, fallback).catch((caught: unknown) => {
    if (caught instanceof WorkboxError && caught.kind === 'forbidden')
      onDenialBody(403, request, caught, handlers);
    if (caught instanceof WorkboxError && caught.kind === 'session')
      onDenialBody(401, request, caught, handlers);
    return null;
  });
}
