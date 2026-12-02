import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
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
    user: {
      findUnique: async () => ({
        role: 'WAREHOUSE',
        custom_role_id: null,
        merchant_id: SHOP,
        status: 'active',
      }),
      findFirst: async () => ({ store_scopes: ['*'], warehouse_scopes: [WH_A] }),
    },
    warehouse: { findMany },
    branch: { findMany },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === SHIPMENT && where.merchant_id === SHOP
          ? { ...shipmentRow, branch_id: null, warehouse_id: wh }
          : null,
    },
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
  return { service, actor, audits };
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

test('AC-TRK-04-05 a role without shipment:track_exceptions is refused before any lookup', async () => {
  const f = fixture(WH_A, ['order:view']);
  assert.equal(await status(f.service.read(f.actor, SHIPMENT, 'c1')), 403);
  assert.equal(f.audits.length, 0);
});
