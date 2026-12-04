import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import {
  LATE_OUTCOMES,
  lateCheckView,
  lateResult,
  referenceHours,
  type StoredLateFinding,
} from './late-delivery-rules';
import { LateDeliveryService } from './late-delivery.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SHIP = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const T0 = new Date('2026-11-20T08:00:00.000Z');
const after = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const timeline = (minutes: number | null, attempts = 1) => ({
  picked_up_at: T0,
  delivered_at: minutes === null ? null : after(minutes),
  out_for_delivery_events: attempts,
});
const ship = (n: number, current_status = 'DELIVERED', warehouse_id = 'WH-A') => ({
  id: SHIP(n),
  tracking_code: `GH${n}`,
  current_status,
  branch_id: null,
  warehouse_id,
});
const stored = (n: number, outcome: string, x: Partial<StoredLateFinding> = {}) => ({
  row_number: n,
  waybill: `GH${n}`,
  reference_hours: 48,
  shipment_id: SHIP(n),
  outcome,
  picked_up_at: T0,
  delivered_at: after(3000),
  transit_minutes: 3000,
  over_minutes: 120,
  delivery_attempts: 2,
  created_by: USER,
  created_at: new Date('2026-12-05T09:00:00.000Z'),
  ...x,
});
const corrupt = (e: CanonicalApiException) => e.getStatus() === 500 && !e.retryable;
const statement = { id: IMPORT, carrier_account_id: ACCOUNT };

type Fixture = {
  role?: string;
  scopes?: { store: string[]; warehouse: string[] };
  status?: string;
  stored?: StoredLateFinding[];
  shipments?: ReturnType<typeof ship>[];
};

function harness(f: Fixture) {
  const calls: Record<string, any[]> = {
    created: [],
    audit: [],
    shipWhere: [],
    eventWhere: [],
    findWhere: [],
  };
  let saved: StoredLateFinding[] = [];
  const events: Record<string, [string, Date, number][]> = {
    [SHIP(1)]: [
      ['IN_TRANSIT', T0, 1],
      ['OUT_FOR_DELIVERY', after(600), 1],
      ['DELIVERED', after(2000), 1],
    ],
    [SHIP(2)]: [
      ['IN_TRANSIT', T0, 2],
      ['OUT_FOR_DELIVERY', after(600), 3],
      ['DELIVERED', after(4000), 1],
    ],
    [SHIP(3)]: [['DELIVERED', after(100), 1]],
  };
  const tx = {
    user: {
      findFirst: async () => ({
        role: f.role ?? 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: f.scopes?.store ?? ['*'],
        warehouse_scopes: f.scopes?.warehouse ?? ['*'],
        carrier_account_scopes: ['*'],
      }),
    },
    carrierStatementImport: {
      findFirst: async (q: any) =>
        q.where.merchant_id === SHOP && q.where.id === IMPORT
          ? { id: IMPORT, carrier_account_id: ACCOUNT, status: f.status ?? 'STAGED' }
          : null,
    },
    lateDeliveryFinding: {
      findMany: async (q: any) => {
        calls.findWhere.push(q.where);
        return calls.created.length ? saved : (f.stored ?? []);
      },
      createMany: async ({ data }: any) => {
        calls.created.push(...data);
        saved = data.map((d: any) => ({ ...d, created_at: new Date() }));
      },
    },
    carrierStatementImportLine: {
      findMany: async () => [1, 2, 3, 4, 9].map((n) => ({ row_number: n, waybill: `GH${n}` })),
    },
    shipment: {
      findMany: async (q: any) => {
        calls.shipWhere.push(q.where);
        const all = f.shipments ?? [];
        return q.where.id ? all.filter((s) => q.where.id.in.includes(s.id)) : all;
      },
    },
    shipmentEvent: {
      groupBy: async (q: any) => {
        calls.eventWhere.push(q.where);
        return q.where.shipment_id.in.flatMap((id: string) =>
          (events[id] ?? []).map(([normalized_status, at, n]) => ({
            shipment_id: id,
            normalized_status,
            _min: { occurred_at: at },
            _count: { _all: n },
          }))
        );
      },
    },
    warehouse: {
      findMany: async (q: any) =>
        ['WH-A', 'WH-B']
          .filter((c) => q.where.OR.some((o: any) => o.code?.in.includes(c)))
          .map((code) => ({ id: `id-${code}`, code })),
    },
    branch: { findMany: async () => [] },
    auditLog: { create: async (q: any) => calls.audit.push(q.data) },
  };
  const db = { $transaction: async (fn: any) => fn(tx) } as unknown as PrismaService;
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT' as any };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: actor,
      effectivePerms: [],
      permSet: new Set(['reconciliation:run_review_audit']),
    }),
  } as unknown as RbacService;
  const run = (id = IMPORT, reference = 48, correlation = 'not-a-uuid') =>
    new LateDeliveryService(db, rbac).run(actor, id, reference, correlation);
  return { run, calls };
}

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => 0,
    (e: CanonicalApiException) => [e.getStatus(), e.code]
  );

test('AC-AUD-06-03 the first run stores one result per line from the tracking events', async () => {
  const shipments = [ship(1), ship(2), ship(3), ship(4, 'IN_TRANSIT')];
  const { run, calls } = harness({ shipments });
  const out = await run();
  assert.equal(out.created, true);
  assert.deepEqual(
    calls.created.map((c) => [c.row_number, c.outcome, c.reference_hours, c.merchant_id]),
    [
      [1, 'ON_TIME', 48, SHOP],
      [2, 'LATE_SUSPECTED', 48, SHOP],
      [3, 'UNVERIFIABLE', 48, SHOP],
      [4, 'NOT_DELIVERED', 48, SHOP],
      [9, 'NO_SHIPMENT', 48, SHOP],
    ]
  );
  assert.deepEqual(calls.shipWhere[0], {
    merchant_id: SHOP,
    tracking_code: { in: ['GH1', 'GH2', 'GH3', 'GH4', 'GH9'] },
    carrier_account_id: ACCOUNT,
  });
  assert.deepEqual(calls.eventWhere[0].shipment_id.in, [SHIP(1), SHIP(2), SHIP(3)]);
  assert.deepEqual(calls.eventWhere[0].shipment, { is: { merchant_id: SHOP } });
  assert.equal(out.data.findings.length, 1);
  assert.deepEqual(
    [out.data.findings[0].over_minutes, out.data.findings[0].delivery_attempts],
    [4000 - 2880, 3]
  );
  assert.equal(calls.audit[0].action, 'carrier_statement_import.late_delivery_checked');
  assert.equal(calls.audit[0].new_value.reference_hours, 48);
  assert.equal(calls.audit[0].new_value.counts.LATE_SUSPECTED, 1);
  assert.equal(calls.audit[0].reason, null, 'a non-UUID correlation id is never stored');
  assert.equal(/GH[0-9]|5555/.test(JSON.stringify(calls.audit)), false, 'no waybill or shipment');
});

test('AC-AUD-06-04 a stored check is returned unchanged; BLOCKED, foreign and malformed refuse', async () => {
  const first = harness({ shipments: [ship(2)] });
  const done = await first.run();
  const replay = harness({
    shipments: [ship(2)],
    stored: first.calls.created.map((c) => ({ ...c, created_at: new Date(done.data.checked_at) })),
  });
  const out = await replay.run();
  assert.equal(out.created, false);
  assert.equal(replay.calls.created.length, 0, 'nothing is written twice');
  assert.deepEqual(out.data, done.data);
  assert.equal(replay.calls.findWhere[0].reference_hours, 48, 'stored per reference');
  assert.deepEqual(await failure(harness({ status: 'BLOCKED' }).run()), [409, 'IMPORT_NOT_STAGED']);
  assert.deepEqual(await failure(harness({}).run('invalid')), [404, 'RESOURCE_NOT_FOUND']);
  assert.deepEqual(await failure(harness({}).run(SHIP(7))), [404, 'RESOURCE_NOT_FOUND']);
  const admin = harness({ role: 'PLATFORM_ADMIN' });
  assert.deepEqual(await failure(admin.run()), [404, 'RESOURCE_NOT_FOUND']);
});

test('AC-AUD-06-05 a shipment outside the warehouse grant refuses the whole check', async () => {
  const shipments = [ship(1, 'DELIVERED', 'WH-A'), ship(2, 'DELIVERED', 'WH-B')];
  const scopes = { store: ['*'], warehouse: ['WH-A'] };
  const denied = harness({ shipments, scopes });
  assert.deepEqual(await failure(denied.run()), [403, 'FORBIDDEN']);
  assert.equal(denied.calls.created.length, 0, 'nothing is stored');
  assert.equal(denied.calls.eventWhere.length, 0, 'no tracking is read before the scope check');
  assert.equal((await harness({ shipments: [shipments[0]], scopes }).run()).created, true);
  const replay = harness({ shipments, scopes, stored: [stored(2, 'LATE_SUSPECTED')] });
  assert.deepEqual(await failure(replay.run()), [403, 'FORBIDDEN']);
});
