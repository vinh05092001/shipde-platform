import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { registerTrackingBodyGuard } from './tracking-body-guard';
import { eventPage, normalizeWaybill, trackingCarrier } from './tracking-lookup';
import { rewriteTrackingPath } from './tracking-path-guard';
import { TrackingService } from './tracking.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SHIPMENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const CURSOR = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const NOW = new Date('2026-12-02T10:00:00Z');

const row = (id: string) => ({
  id,
  raw_status: 'raw',
  normalized_status: 'IN_TRANSIT' as const,
  occurred_at: NOW,
  received_at: NOW,
  source: 'WEBHOOK',
});

/** A tenant-wide OWNER and one GHN shipment `GHN123`; `stored` events are returned by the SQL page. */
function fixture(permissions = ['shipment:track_exceptions'], stored = 0) {
  const audits: Array<{ data: Record<string, unknown> }> = [];
  const shipmentWheres: Array<Record<string, unknown>> = [];
  const sql: string[] = [];
  const shipment = {
    id: SHIPMENT,
    order_id: USER,
    carrier_code: 'GHN',
    tracking_code: 'GHN123',
    current_status: 'PICKING',
    branch_id: null,
    warehouse_id: null,
  };
  const user = {
    role: 'OWNER',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
  };
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: async () => user, findFirst: async () => user },
    warehouse: { findMany: async () => [] },
    branch: { findMany: async () => [] },
    shipment: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        shipmentWheres.push(where);
        const hit =
          where.merchant_id === SHOP &&
          (where.id === SHIPMENT ||
            (where.tracking_code === 'GHN123' &&
              [undefined, 'GHN'].includes(where.carrier_code as string)));
        return hit ? shipment : null;
      },
    },
    trackingStatusMappingVersion: { findMany: async () => [] },
    shipmentEvent: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === CURSOR ? { id: CURSOR } : null,
      findMany: async () => [],
      aggregate: async () => ({ _count: { _all: 0 }, _max: { received_at: null } }),
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      // Nested Prisma.sql fragments carry their own strings; flatten them for the assertions.
      const nested = values.map((v) => (v as { strings?: string[] })?.strings?.join('?') ?? '');
      sql.push([strings.join('?'), ...nested].join(' '));
      if (strings.join('').includes('now()')) return [{ now: NOW }];
      const take = values.at(-1) as number;
      return Array.from({ length: Math.min(stored, take) }, (_, i) => row(`e${i}`));
    },
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: { create: async (args: { data: Record<string, unknown> }) => void audits.push(args) },
  };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new TrackingService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'OWNER', sessionId: 's1' };
  return { service, actor, audits, shipmentWheres, sql };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as {
      error: { code: string; fields?: Array<{ field: string }> };
    };
    return { status: err.getStatus(), code: body.error.code, field: body.error.fields?.[0]?.field };
  }
  return { status: 200 };
}

test('AC-TRK-04-06 a typed waybill takes the stored form; impossible codes are unknown', () => {
  assert.equal(normalizeWaybill(' ghn 12\t3 '), 'GHN123');
  assert.equal(normalizeWaybill('vtp.01-a_b'), 'VTP.01-A_B');
  assert.equal(normalizeWaybill(' _ghn123'), '_GHN123');
  assert.equal(normalizeWaybill('.-'), '.-');
  for (const raw of ['', '   ', '~invalid', 'a/b', 'GHN%FF', 'Ğ1', 'A'.repeat(129), 7, null])
    assert.equal(normalizeWaybill(raw), null, String(raw));
  assert.equal(normalizeWaybill('A'.repeat(128)), 'A'.repeat(128));
});

test('AC-TRK-04-06 the carrier filter takes aliases in any case; others are 400', async () => {
  assert.equal(trackingCarrier(undefined), undefined);
  assert.equal(trackingCarrier('vtp'), 'VIETTEL_POST');
  assert.equal(trackingCarrier(' jt_express '), 'JT');
  for (const raw of ['constructor', '__proto__', 'XYZ', '', ['GHN', 'GHN'], { a: 1 }])
    assert.deepEqual(await failure(Promise.resolve().then(() => trackingCarrier(raw))), {
      status: 400,
      code: 'VALIDATION_ERROR',
      field: 'carrier',
    });
});

test('AC-TRK-04-06 the waybill lookup is pinned to the shop and returns the timeline', async () => {
  const f = fixture();
  const { view } = await f.service.readByWaybill(f.actor, ' ghn123 ', 'ghn', 'c1');
  assert.equal(view.shipment_id, SHIPMENT);
  assert.deepEqual(f.shipmentWheres[0], {
    merchant_id: SHOP,
    tracking_code: 'GHN123',
    carrier_code: 'GHN',
  });
});

test('AC-TRK-04-07 other carrier, unknown and impossible codes are one 404 audited without the code', async () => {
  for (const [code, carrier] of [
    ['GHN123', 'VTP'],
    ['GHN999', undefined],
    ['~invalid', undefined],
  ]) {
    const f = fixture();
    assert.equal(
      (await failure(f.service.readByWaybill(f.actor, code!, carrier, 'phone0912345678'))).status,
      404
    );
    assert.equal(f.audits.length, 1);
    assert.equal(f.audits[0].data.entity_id, 'waybill');
    assert.deepEqual(f.audits[0].data.new_value, { correlation_id: null });
    assert.doesNotMatch(JSON.stringify(f.audits), /GHN|invalid|0912/);
  }
});

test('AC-TRK-04-07 the permission is decided before the carrier or page parameters', async () => {
  const f = fixture(['order:view']);
  assert.equal(
    (await failure(f.service.readByWaybill(f.actor, 'GHN123', 'XYZ', 'c1'))).status,
    403
  );
  assert.equal(
    (await failure(f.service.readEvents(f.actor, SHIPMENT, { limit: '0' }, 'c1'))).status,
    403
  );
  assert.equal(f.shipmentWheres.length + f.audits.length, 0);
});

test('AC-TRK-04-08 page parameters: decimal limit 1..200 (default 50), UUID cursor', async () => {
  assert.deepEqual(eventPage({}), { before: null, limit: 50 });
  assert.deepEqual(eventPage({ before: CURSOR.toUpperCase(), limit: '200' }), {
    before: CURSOR,
    limit: 200,
  });
  for (const limit of ['0', '01', '201', '1.5', '-1', '+1', '1e2', '', ['1', '2']])
    assert.equal(
      (await failure(Promise.resolve().then(() => eventPage({ limit })))).field,
      'limit',
      String(limit)
    );
  for (const before of ['x', '', [CURSOR, CURSOR]])
    assert.equal(
      (await failure(Promise.resolve().then(() => eventPage({ before })))).field,
      'before'
    );
});

test('AC-TRK-04-08 a page holds limit events and the next cursor while older ones exist', async () => {
  const full = fixture(undefined, 5);
  const page = await full.service.readEvents(full.actor, SHIPMENT, { limit: '2' }, 'c1');
  assert.deepEqual(
    page.data.events.map((e) => e.id),
    ['e0', 'e1']
  );
  assert.equal(page.data.next_cursor, 'e1');
  assert.equal(page.page_size, 2);
  assert.doesNotMatch(JSON.stringify(page), /raw_payload/);
  const last = fixture(undefined, 2);
  const tail = await last.service.readEvents(
    last.actor,
    SHIPMENT,
    { before: CURSOR, limit: '2' },
    'c1'
  );
  assert.equal(tail.data.next_cursor, null);
  // The cursor row is compared in SQL as a row value, pinned to the shop's shipment.
  const query = last.sql.find((q) => q.includes('shipment_events'))!;
  assert.match(query, /\(e\.occurred_at, e\.received_at, e\.id\) </);
  assert.match(query, /s\.merchant_id = \?::uuid/);
});

test('AC-TRK-04-08 a cursor of no event of this shipment is 400; a hidden shipment is 404', async () => {
  const f = fixture();
  const other = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
  assert.deepEqual(
    await failure(f.service.readEvents(f.actor, SHIPMENT, { before: other }, 'c1')),
    {
      status: 400,
      code: 'VALIDATION_ERROR',
      field: 'before',
    }
  );
  assert.equal((await failure(f.service.readEvents(f.actor, other, {}, 'c1'))).status, 404);
  assert.equal(f.audits.length, 1);
});

test('AC-TRK-04-07 undecodable segments of the A2 routes are rewritten; bodies are refused', () => {
  assert.equal(
    rewriteTrackingPath('/api/v1/tracking/waybills/%FF?carrier=GHN'),
    '/api/v1/tracking/waybills/~invalid?carrier=GHN'
  );
  assert.equal(
    rewriteTrackingPath('/api/v1/shipments/%FF/tracking/events'),
    '/api/v1/shipments/invalid/tracking/events'
  );
  for (const url of ['/api/v1/tracking/waybills/GHN123', '/api/v1/tracking/waybills/%FF/x'])
    assert.equal(rewriteTrackingPath(url), url);
  for (const url of [
    `/api/v1/shipments/${SHIPMENT}/tracking/events`,
    '/api/v1/tracking/waybills/GHN1/',
  ]) {
    let passed = false;
    registerTrackingBodyGuard({
      use: (fn: (req: unknown, res: unknown, next: () => void) => void) =>
        fn(
          { method: 'GET', url, headers: { 'content-length': '2' }, resume: () => undefined },
          { writeHead: () => undefined, end: () => undefined },
          () => (passed = true)
        ),
    });
    assert.equal(passed, false, url);
  }
});
