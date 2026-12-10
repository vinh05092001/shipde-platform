import { expect } from '@playwright/test';
import { answer as codAnswer, dashboard as codDashboard } from './cod-dashboard-harness';
import { contractErrors } from './openapi-response';

// FEAT-DASH-01 D22 companion reads of /dashboard, stubbed and validated against openapi.yaml:
// the five newest shipments, today's pickups waiting for handover and the COD dashboard.
export const SHIPMENTS_PATH = '/api/v1/shipments';
export const PICKUPS_PATH = '/api/v1/pickup-requests';
export const COD_PATH = '/api/v1/cod-ledger/dashboard';
export const ALL_EXTRA_PERMISSIONS = [
  'shipment:track_exceptions',
  'shipment:print_handover',
  'reconciliation:run_review_audit',
];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT', 'GHN'] as const;
const STATUSES = ['IN_TRANSIT', 'DELIVERED', 'OUT_FOR_DELIVERY', 'RETURNING', 'PICKING'] as const;
const NAMES = ['Nguyễn Thị Hoa', 'Trần Văn Bình', 'Lê Minh Anh', 'Phạm Quốc Huy', 'Đỗ Thu Trang'];
const CODES = ['GHN8823410VN', 'S1029384.HN', 'VTP774512903', 'JT0099213847', 'GHN8823397VN'];

export function shipmentItem(i: number) {
  return {
    id: id(100 + i),
    tracking_code: CODES[i % CODES.length],
    carrier_code: CARRIERS[i % CARRIERS.length],
    status: STATUSES[i % STATUSES.length],
    order_code: `DH-${1000 + i}`,
    recipient_name: NAMES[i % NAMES.length],
    cod_amount: [450_000, 1_250_000, 320_000, 0, 2_150_000][i % 5],
    warehouse_id: null,
    created_at: new Date(Date.parse('2026-12-05T03:42:00.000Z') - i * 47 * 60_000).toISOString(),
  };
}

export const shipmentsOk = (count = 5) => ({
  status: 200,
  json: {
    data: { items: Array.from({ length: count }, (_, i) => shipmentItem(i)), next_cursor: null },
    meta: { correlation_id: 'corr-shipments', limit: 5 },
  },
});

export function pickupItem(date: string, n: number, parcels: number) {
  return {
    id: id(200 + n),
    status: 'REQUESTED',
    carrier_account_id: id(300),
    carrier_code: 'GHN',
    warehouse_id: id(400),
    pickup_date: date,
    shift: 'MORNING',
    window_start: `${date}T01:00:00.000Z`,
    window_end: `${date}T05:00:00.000Z`,
    shipment_ids: Array.from({ length: parcels }, (_, i) => id(500 + n * 50 + i)),
    created_by: id(600),
    created_at: `${date}T00:10:00.000Z`,
    cancelled_at: null,
    cancelled_by: null,
  };
}

export const pickupsOk = (date: string, count = 1) => ({
  status: 200,
  json: {
    data: Array.from({ length: count }, (_, n) => pickupItem(date, n, 18)),
    meta: { correlation_id: 'corr-pickups', next_cursor: null },
  },
});

/** GHN one SHORT, JT one MULTIPLE_STATEMENTS: two shipments to check. */
export const codOk = () => ({ status: 200, ...codAnswer(codDashboard(), 'corr-cod') });

export interface ExtraStubs {
  shipments?: { status: number; json: unknown };
  pickups?: { status: number; json: unknown };
  cod?: { status: number; json: unknown };
}

const OPERATION: Record<keyof ExtraStubs, string> = {
  shipments: 'listShipments',
  pickups: 'listPickupRequests',
  cod: 'getCodDashboard',
};

/** The stub answering `pathname` (and its exact query), or null when it is not a companion read. */
export function extraFor(
  stubs: ExtraStubs,
  pathname: string,
  search: string,
  businessDate: string
): { status: number; json: unknown } | null | 'unexpected' {
  let key: keyof ExtraStubs | null = null;
  if (pathname === SHIPMENTS_PATH) {
    expect(search).toBe('?limit=5');
    key = 'shipments';
  } else if (pathname === PICKUPS_PATH) {
    expect(search).toBe(`?pickup_date=${businessDate}&status=REQUESTED`);
    key = 'pickups';
  } else if (pathname === COD_PATH) {
    expect(search).toBe('');
    key = 'cod';
  }
  if (!key) return null;
  const stub = stubs[key];
  if (!stub) return 'unexpected';
  expect(contractErrors(OPERATION[key], stub.status, stub.json), OPERATION[key]).toEqual([]);
  return stub;
}
