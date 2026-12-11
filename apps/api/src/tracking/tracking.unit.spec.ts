import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { registerTrackingBodyGuard } from './tracking-body-guard';
import { TrackingService } from './tracking.service';
import {
  currentState,
  freshnessState,
  trackingView,
  type TrackingEventRow,
  type TrackingShipmentRow,
} from './tracking-view';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SHIPMENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const NOW = new Date('2026-12-02T10:00:00Z');

function event(
  id: string,
  status: TrackingEventRow['normalized_status'],
  occurred: string,
  received: string
) {
  return {
    id,
    raw_status: `raw-${status}`,
    normalized_status: status,
    occurred_at: new Date(occurred),
    received_at: new Date(received),
    source: 'WEBHOOK',
  };
}

const shipmentRow: TrackingShipmentRow = {
  id: SHIPMENT,
  order_id: USER,
  carrier_code: 'GHN',
  tracking_code: 'GHN123',
  current_status: 'PICKING',
};

test('AC-TRK-04-02 the event that occurred last sets the state, not the one that arrived last', () => {
  assert.deepEqual(currentState('DRAFT', undefined), {
    status: 'DRAFT',
    source: 'SHIPMENT_RECORD',
    at: null,
  });
  const latest = event('e2', 'OUT_FOR_DELIVERY', '2026-12-02T08:00:00Z', '2026-12-02T08:01:00Z');
  assert.deepEqual(currentState('PICKING', latest), {
    status: 'OUT_FOR_DELIVERY',
    source: 'EVENT',
    at: '2026-12-02T08:00:00.000Z',
  });
});

test('AC-TRK-04-03 freshness: no events, final, stale after 24 hours, else fresh', () => {
  const at = (iso: string) => new Date(iso);
  assert.equal(freshnessState('IN_TRANSIT', null, NOW), 'NO_EVENTS');
  assert.equal(freshnessState('DELIVERED', at('2026-11-01T00:00:00Z'), NOW), 'FINAL');
  assert.equal(freshnessState('IN_TRANSIT', at('2026-12-01T10:00:00Z'), NOW), 'FRESH');
  assert.equal(freshnessState('IN_TRANSIT', at('2026-12-01T09:59:59Z'), NOW), 'STALE');
});

test('AC-TRK-04-01 the view carries no raw payload and reports truncation', () => {
  const rows = [
    {
      ...event('e2', 'IN_TRANSIT', '2026-12-02T09:00:00Z', '2026-12-02T09:00:05Z'),
      raw_payload: { phone: 'SECRET-MARKER' },
    },
    event('e1', 'PICKING', '2026-12-02T07:00:00Z', '2026-12-02T09:30:00Z'),
  ];
  const view = trackingView(shipmentRow, rows, 3, new Date('2026-12-02T09:30:00Z'), NOW);
  assert.doesNotMatch(JSON.stringify(view), /SECRET-MARKER|raw_payload/);
  assert.equal(view.current_status, 'IN_TRANSIT');
  assert.equal(view.recorded_status, 'PICKING');
  assert.deepEqual(view.freshness, {
    state: 'FRESH',
    last_received_at: '2026-12-02T09:30:00.000Z',
    stale_after_hours: 24,
  });
  assert.deepEqual(
    view.events.map((e) => e.id),
    ['e2', 'e1']
  );
  assert.equal(view.events_total, 3);
  assert.equal(view.events_truncated, true);
});

/** A one-shop database for the service: a WAREHOUSE user granted WH_A, one shipment stored at `wh`. */
function fixture(wh: string, permissions = ['shipment:track_exceptions']) {
  const audits: unknown[] = [];
  const userWheres: unknown[] = [];
  const userRow = {
    role: 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) => {
    userWheres.push(where);
    return where.merchant_id === undefined || where.merchant_id === SHOP ? userRow : null;
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({
    where,
  }: {
    where: { OR: Array<{ id?: { in: string[] }; code?: { in: string[] } }> };
  }) =>
    rows.filter((row) =>
      where.OR.some((c) => c.id?.in.includes(row.id) || c.code?.in.includes(row.code))
    );
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: userLookup, findFirst: userLookup },
    warehouse: { findMany },
    branch: { findMany },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === SHIPMENT && where.merchant_id === SHOP
          ? { ...shipmentRow, branch_id: null, warehouse_id: wh }
          : null,
    },
    trackingStatusMappingVersion: { findMany: async () => [] },
    shipmentEvent: {
      findMany: async () => [
        event('e1', 'IN_TRANSIT', '2026-12-02T09:00:00Z', '2026-12-02T09:00:01Z'),
      ],
      aggregate: async () => ({
        _count: { _all: 1 },
        _max: { received_at: new Date('2026-12-02T09:00:01Z') },
      }),
    },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: { create: async (args: unknown) => void audits.push(args) },
  };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new TrackingService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'WAREHOUSE', sessionId: 's1' };
  return { service, actor, audits, userWheres };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

test('AC-TRK-04-04 a warehouse grant sees its shipment, by id or by the row code', async () => {
  const byId = fixture(WH_A);
  const { view, evaluated_at } = await byId.service.read(byId.actor, SHIPMENT, 'c1');
  assert.equal(view.current_status, 'IN_TRANSIT');
  assert.equal(evaluated_at, NOW.toISOString());
  const byCode = fixture('HN-01');
  assert.equal(await status(byCode.service.read(byCode.actor, SHIPMENT.toUpperCase(), 'c1')), 200);
});

test('AC-TRK-04-04 another warehouse, an unknown or a malformed id is the same audited 404', async () => {
  for (const [wh, id] of [
    [WH_B, SHIPMENT],
    [WH_A, WH_B],
    [WH_A, 'not-a-uuid'],
  ]) {
    const f = fixture(wh);
    assert.equal(await status(f.service.read(f.actor, id, 'c1')), 404);
    assert.equal(f.audits.length, 1);
  }
});

test('TASK-AI-268 AC2 the 404 audit keeps a UUID correlation id and drops free text', async () => {
  const uuid = '3f2b8c1e-9a4d-4e7f-8b6a-1c2d3e4f5a6b';
  for (const [correlation, stored] of [
    ['0912345678', null],
    [uuid, uuid],
  ]) {
    const f = fixture(WH_B);
    assert.equal(await status(f.service.read(f.actor, SHIPMENT, correlation as string)), 404);
    const [{ data }] = f.audits as { data: { new_value: unknown } }[];
    assert.deepEqual(data.new_value, { correlation_id: stored });
  }
});

test('AC-TRK-04-05 a role without shipment:track_exceptions is refused before any lookup', async () => {
  const f = fixture(WH_A, ['order:view']);
  assert.equal(await status(f.service.read(f.actor, SHIPMENT, 'c1')), 403);
  assert.equal(f.audits.length, 0);
});

test('AC-TRK-04-05 every user read is pinned to the session tenant', async () => {
  const f = fixture(WH_A);
  await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.ok(f.userWheres.length > 0);
  for (const where of f.userWheres)
    assert.equal((where as { merchant_id?: string }).merchant_id, SHOP);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

/** The first middleware the production order registers, so it runs before every reader and route. */
function firstMiddleware(): Middleware {
  const chain: unknown[][] = [];
  const settings = new Map<string, unknown>();
  const app = {
    set: (setting: string, value: unknown) => void settings.set(setting, value),
    use: (...args: unknown[]) => void chain.push(args),
    useBodyParser: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  assert.equal(typeof settings.get('query parser'), 'function', 'uncapped query parser installed');
  const [first] = chain;
  assert.equal(first.length, 1, 'registered for every path');
  return first[0] as Middleware;
}

test('AC-TRK-04-04 an undecodable id is rewritten before the routes, keeping no raw value', () => {
  const guard = firstMiddleware();
  const run = (url: string) => {
    const req = { method: 'GET', url, headers: {} };
    let passed = false;
    guard(req, {}, () => (passed = true));
    assert.equal(passed, true);
    return req.url;
  };
  for (const raw of ['%FF', '%E0%A4%A', 'ab%ZZ'])
    assert.equal(
      run(`/api/v1/shipments/${raw}/tracking?x=1`),
      '/api/v1/shipments/invalid/tracking?x=1'
    );
  assert.equal(
    run('http://h/API/V1/Shipments/%FF/Tracking/'),
    'http://h/API/V1/Shipments/invalid/Tracking/'
  );
  for (const url of [
    `/api/v1/shipments/${SHIPMENT}/tracking`,
    '/api/v1/shipments/a%20b/tracking',
    '/api/v1/orders/%FF',
  ])
    assert.equal(run(url), url);
});

test('AC-TRK-04-04 the rewritten id is the same audited 404 and stores no raw value', async () => {
  const f = fixture(WH_A);
  assert.equal(await status(f.service.read(f.actor, 'invalid', 'c1')), 404);
  assert.equal(f.audits.length, 1);
  assert.doesNotMatch(JSON.stringify(f.audits), /%FF|invalid"/);
});

test('D7 a zero Content-Length in any decimal spelling is no body; others are refused', () => {
  const url = `/api/v1/shipments/${SHIPMENT}/tracking`;
  const passes = (headers: Record<string, string>) => {
    let passed = false;
    const app = {
      use: (fn: Middleware) =>
        fn(
          { method: 'GET', url, headers, resume: () => undefined },
          { writeHead: () => undefined, end: () => undefined },
          () => (passed = true)
        ),
    };
    registerTrackingBodyGuard(app);
    return passed;
  };
  assert.equal(passes({}), true);
  for (const length of ['0', '00', '000']) assert.equal(passes({ 'content-length': length }), true);
  for (const length of ['1', '01', '-0', '+0', '0x0', ' 0a', 'abc'])
    assert.equal(passes({ 'content-length': length }), false, length);
  assert.equal(passes({ 'transfer-encoding': 'chunked' }), false);
  assert.equal(passes({ 'content-length': '00', 'transfer-encoding': 'chunked' }), false);
});

test('the tracking view presents a mapped failure separately from the coarser shipment status', () => {
  const failed = event('failure', 'IN_TRANSIT', '2026-12-02T08:00:00Z', '2026-12-02T08:01:00Z');
  const view = trackingView(shipmentRow, [failed], 1, failed.received_at, NOW, true);
  assert.equal(view.current_status, 'DELIVERY_FAILED');
  assert.equal(currentState('IN_TRANSIT', failed).status, 'IN_TRANSIT');
  assert.equal(freshnessState('DELIVERY_FAILED', failed.received_at, NOW), 'FRESH');
});
