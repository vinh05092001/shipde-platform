import type { CarrierAccountCircuits } from '@shipde/contracts';

export type CarrierCircuitState = CarrierAccountCircuits['state'];
export type CarrierCircuit = CarrierAccountCircuits['circuits'][number];
import {
  closed,
  CodLedgerApiError,
  getSessionJson,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';

export const CARRIER_CIRCUITS_PATH = '/api/v1/carrier-isolation/circuits';
export const CIRCUIT_STATES = ['CLOSED', 'OPEN', 'HALF_OPEN'] as const;
export const ISOLATION_PAGE_SIZES = [20, 50, 100] as const;
export type IsolationPageSize = (typeof ISOLATION_PAGE_SIZES)[number];

export const CIRCUIT_STATE_LABELS: Record<CarrierCircuitState, string> = {
  CLOSED: 'Bình thường',
  HALF_OPEN: 'Đang thăm dò',
  OPEN: 'Đang ngắt mạch',
};

const ACCOUNT_KEYS = ['carrier_account_id', 'carrier_code', 'state', 'circuits'];
const CIRCUIT_KEYS = [
  'capability',
  'state',
  'consecutive_failures',
  'in_flight',
  'retry_after_seconds',
];

function isCircuit(v: unknown): v is CarrierCircuit {
  return (
    isObject(v) &&
    closed(v, CIRCUIT_KEYS) &&
    typeof v.capability === 'string' &&
    v.capability.trim() !== '' &&
    oneOf(CIRCUIT_STATES, v.state) &&
    isVnd(v.consecutive_failures, 0) &&
    isVnd(v.in_flight, 0) &&
    (v.retry_after_seconds === null || isVnd(v.retry_after_seconds, 0))
  );
}

export function isCarrierAccountCircuits(v: unknown): v is CarrierAccountCircuits {
  if (
    !isObject(v) ||
    !closed(v, ACCOUNT_KEYS) ||
    !isUuid(v.carrier_account_id) ||
    typeof v.carrier_code !== 'string' ||
    v.carrier_code.trim() === '' ||
    !oneOf(CIRCUIT_STATES, v.state) ||
    !Array.isArray(v.circuits) ||
    !v.circuits.every(isCircuit)
  ) {
    return false;
  }
  const circuits = v.circuits as CarrierCircuit[];
  if (circuits.length === 0 && v.state !== 'CLOSED') return false;
  return true;
}

export interface CarrierCircuitsPage {
  items: CarrierAccountCircuits[];
  page: number;
  pageSize: number;
  correlationId: string;
}

export function decodeCarrierCircuits(
  body: unknown,
  expectedPage: number,
  expectedPageSize: number
): CarrierCircuitsPage | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const meta = body.meta;
  if (
    !isObject(meta) ||
    !closed(meta, ['correlation_id', 'page', 'page_size']) ||
    typeof meta.correlation_id !== 'string' ||
    meta.correlation_id.trim() === '' ||
    meta.page !== expectedPage ||
    meta.page_size !== expectedPageSize
  ) {
    return null;
  }
  if (
    !Array.isArray(body.data) ||
    body.data.length > expectedPageSize ||
    !body.data.every(isCarrierAccountCircuits)
  ) {
    return null;
  }
  return {
    items: body.data as CarrierAccountCircuits[],
    page: meta.page,
    pageSize: meta.page_size,
    correlationId: meta.correlation_id,
  };
}

export const DEFAULT_ISOLATION_PAGE_SIZE: IsolationPageSize = 50;

export interface IsolationView {
  page: number;
  pageSize: IsolationPageSize;
}

/** Reads the page and page size from the address; unknown values fall back to the defaults. */
export function readIsolationView(search: string): IsolationView {
  const params = new URLSearchParams(search);
  const size = Number(params.get('page_size'));
  const rawPage = params.get('page') ?? '';
  const page = /^[1-9]\d{0,5}$/.test(rawPage) ? Number(rawPage) : 1;
  return {
    page,
    pageSize: (ISOLATION_PAGE_SIZES as readonly number[]).includes(size)
      ? (size as IsolationPageSize)
      : DEFAULT_ISOLATION_PAGE_SIZE,
  };
}

/** Writes the view into the address, keeping unrelated parameters and omitting defaults. */
export function isolationViewParams(view: IsolationView, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  if (view.page > 1) params.set('page', String(view.page));
  else params.delete('page');
  if (view.pageSize !== DEFAULT_ISOLATION_PAGE_SIZE) params.set('page_size', String(view.pageSize));
  else params.delete('page_size');
  return params;
}

export interface CarrierCircuitsQuery {
  page: number;
  pageSize: IsolationPageSize;
  attempt: number;
}

export async function loadCarrierCircuits(
  token: string,
  query: CarrierCircuitsQuery,
  signal: AbortSignal
): Promise<CarrierCircuitsPage> {
  const params = new URLSearchParams({
    page: String(query.page),
    page_size: String(query.pageSize),
  });
  const { body, correlationId } = await getSessionJson(
    token,
    `${CARRIER_CIRCUITS_PATH}?${params.toString()}`,
    signal
  );
  const decoded = decodeCarrierCircuits(body, query.page, query.pageSize);
  if (!decoded) throw new CodLedgerApiError('unavailable', correlationId);
  return decoded;
}
