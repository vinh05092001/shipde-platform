import { sessionFetch as fetch } from '@/lib/session-transport';
import { API_BASE, correlationOf, headers, isObject, isUuid, oneOf } from './api';

/**
 * The safe picker read of carrier accounts: `GET /api/v1/carrier-accounts/options`. Unlike the full
 * list it is open to every role that must name an account (shipment create, reconciliation), and
 * its rows are limited to the caller's carrier-account/warehouse scope. It never has credentials.
 */
export const OPTIONS_PAGE_SIZE = 200;
export const OPTIONS_PATH = `/api/v1/carrier-accounts/options?page=1&page_size=${OPTIONS_PAGE_SIZE}`;

export const OPTION_CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;

export interface CarrierAccountOption {
  /** Always lower case, so it compares with ids typed or read elsewhere. */
  id: string;
  carrier_code: (typeof OPTION_CARRIERS)[number];
  alias: string;
  environment: 'sandbox' | 'production';
  permission_profile: 'OBSERVE' | 'ACTION';
  status: string;
  warehouse_id: string | null;
}

const OPTION_KEYS = [
  'id',
  'carrier_code',
  'alias',
  'environment',
  'permission_profile',
  'status',
  'warehouse_id',
] as const;

/**
 * A closed schema: a row with a missing, mistyped or unknown field is malformed, so a field the
 * picker never asked for (a token, a secret) cannot slip through into the page.
 */
export function isAccountOption(v: unknown): v is CarrierAccountOption {
  return (
    isObject(v) &&
    Object.keys(v).length === OPTION_KEYS.length &&
    OPTION_KEYS.every((key) => key in v) &&
    isUuid(v.id) &&
    oneOf(v.carrier_code, OPTION_CARRIERS) &&
    typeof v.alias === 'string' &&
    oneOf(v.environment, ['sandbox', 'production']) &&
    oneOf(v.permission_profile, ['OBSERVE', 'ACTION']) &&
    typeof v.status === 'string' &&
    (v.warehouse_id === null || isUuid(v.warehouse_id))
  );
}

/** All rows or nothing: one malformed row refuses the whole list, never a partial one. */
export function decodeAccountOptions(data: unknown): CarrierAccountOption[] | null {
  if (!Array.isArray(data) || !data.every(isAccountOption)) return null;
  return data.map((row) => ({
    ...row,
    id: row.id.toLowerCase(),
    warehouse_id: row.warehouse_id === null ? null : row.warehouse_id.toLowerCase(),
  }));
}

export type OptionsResult =
  | { kind: 'ok'; options: CarrierAccountOption[]; correlationId: string | null }
  | { kind: 'forbidden' | 'expired' | 'failed'; correlationId: string | null };

/** One bounded read (first 200 rows). Server text is never kept; only a kind and a reference. */
export async function listAccountOptions(
  token: string | null,
  signal?: AbortSignal
): Promise<OptionsResult> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${OPTIONS_PATH}`, {
      headers: headers(token),
      cache: 'no-store',
      signal,
    });
  } catch {
    return { kind: 'failed', correlationId: null };
  }
  const body: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, body);
  if (res.status === 401) return { kind: 'expired', correlationId };
  if (res.status === 403) return { kind: 'forbidden', correlationId };
  const metaOk =
    isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string';
  const options = res.status === 200 && metaOk ? decodeAccountOptions(body.data) : null;
  return options ? { kind: 'ok', options, correlationId } : { kind: 'failed', correlationId };
}

// Several pickers on one screen share a single request per token while it is in flight.
const inFlight = new Map<string, Promise<OptionsResult>>();

/** `listAccountOptions` with in-flight de-duplication; a settled answer is never reused. */
export function sharedAccountOptions(token: string | null): Promise<OptionsResult> {
  const key = token ?? '';
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = listAccountOptions(token).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}
