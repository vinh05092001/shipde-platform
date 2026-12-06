import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import type { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { LineCandidate } from './statement-match-rules';
import { StatementMatchService } from './statement-match.service';
import {
  decideStatementLines,
  lineSourceOrderId,
  secondaryLookupIds,
  type OrderCandidate,
} from './statement-source-order';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SHIP = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;

const byWaybill = (n: number, code: string, warehouse_id = 'WH-A'): LineCandidate => ({
  id: SHIP(n),
  tracking_code: code,
  branch_id: null,
  warehouse_id,
  normalized: code,
});
const byOrder = (n: number, order_code: string, warehouse_id = 'WH-A'): OrderCandidate => ({
  id: SHIP(n),
  order_code,
  branch_id: null,
  warehouse_id,
});

/** Unknown waybills X1–X5, a known waybill, a primary twin, and X8 pointing at the known parcel. */
const LINES = [
  { row_number: 1, waybill: 'X1', source_order_id: 'ORD-ONE' },
  { row_number: 2, waybill: 'X2', source_order_id: 'ORD-TWICE' },
  { row_number: 3, waybill: 'X3', source_order_id: 'ord-one' },
  { row_number: 4, waybill: 'X4', source_order_id: 'ORD-NONE' },
  { row_number: 5, waybill: 'X5', source_order_id: null },
  { row_number: 6, waybill: 'KNOWN', source_order_id: 'ORD-ONE' },
  { row_number: 7, waybill: 'TWIN', source_order_id: 'ORD-ONE' },
  { row_number: 8, waybill: 'X8', source_order_id: 'ORD-KNOWN' },
];
const WAYBILLS = [byWaybill(6, 'KNOWN'), byWaybill(7, 'TWIN'), byWaybill(8, 'TWIN')];
const ORDERS = [
  byOrder(1, 'ORD-ONE'),
  byOrder(2, 'ORD-TWICE'),
  byOrder(3, 'ORD-TWICE'),
  byOrder(6, 'ORD-KNOWN'),
];

type Fixture = { warehouses?: string[]; lines?: typeof LINES; orders?: OrderCandidate[] };

function harness(f: Fixture) {
  const calls: Record<string, any[]> = { created: [], audit: [], sql: [], sweeps: [] };
  let saved: any[] = [];
  let committed = false;
  const tx = {
    user: {
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: f.warehouses ?? ['*'],
        carrier_account_scopes: ['*'],
      }),
    },
    carrierStatementImport: {
      findFirst: async () => ({ id: IMPORT, carrier_account_id: ACCOUNT, status: 'STAGED' }),
    },
    waybillMatchResult: {
      findMany: async () => saved,
      createMany: async ({ data }: any) => {
        calls.created.push(...data);
        saved = data.map((d: any) => ({ ...d, created_at: new Date('2026-12-04T09:00:00Z') }));
      },
    },
    carrierStatementImportLine: { findMany: async () => f.lines ?? LINES },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = Prisma.sql(strings, ...values);
      calls.sql.push({ text: q.sql, values: q.values });
      return q.sql.includes('order_code = ANY') ? (f.orders ?? ORDERS) : WAYBILLS;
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
  const db = {
    $transaction: async (fn: any) => {
      committed = false;
      const result = await fn(tx);
      committed = true;
      return result;
    },
    $queryRaw: async ({ values }: { values: unknown[] }) => {
      calls.sweeps.push({ afterCommit: committed, parameters: values });
      return [];
    },
  } as unknown as PrismaService;
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT' as any };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: actor,
      effectivePerms: [],
      permSet: new Set(['reconciliation:run_review_audit']),
    }),
  } as unknown as RbacService;
  const run = () => new StatementMatchService(db, rbac).run(actor, IMPORT, 'not-a-uuid');
  return { run, calls };
}

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => 0,
    (e: CanonicalApiException) => [e.getStatus(), e.code]
  );

const row = (c: any) => [c.row_number, c.rule, c.status, c.reason, c.shipment_id];

test('AC-MAT-02-06 unknown waybills are decided by their source order id, one result per line', async () => {
  const { run, calls } = harness({});
  const out = await run();
  assert.equal(out.created, true);
  assert.deepEqual(calls.created.slice(0, 5).map(row), [
    [1, 'SECONDARY_EXACT', 'MATCHED', null, SHIP(1)],
    [2, 'SECONDARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null],
    [3, 'SECONDARY_EXACT', 'NO_MATCH', 'NO_CANDIDATE', null],
    [4, 'SECONDARY_EXACT', 'NO_MATCH', 'NO_CANDIDATE', null],
    [5, 'PRIMARY_EXACT', 'NO_MATCH', 'NO_SOURCE_ORDER_ID', null],
  ]);
  assert.ok(calls.created.every((c) => c.normalization_version === 1 && c.merchant_id === SHOP));
  assert.deepEqual(out.data.counts, { MATCHED: 2, NO_MATCH: 3, AMBIGUOUS: 3 });
  assert.equal(calls.audit[0].new_value.secondary_matched, 1);
  assert.equal(/ORD|5555/.test(JSON.stringify(calls.audit)), false, 'no order id or shipment');
});

test('AC-MAT-02-07 primary answers stand and are never looked up; a claimed parcel is AMBIGUOUS', async () => {
  const { run, calls } = harness({});
  await run();
  assert.deepEqual(calls.created.slice(5).map(row), [
    [6, 'PRIMARY_EXACT', 'MATCHED', null, SHIP(6)],
    [7, 'PRIMARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null],
    [8, 'SECONDARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null],
  ]);
  const secondary = calls.sql.filter((q) => q.text.includes('order_code = ANY'));
  assert.equal(secondary.length, 1);
  assert.deepEqual(secondary[0].values[2], [
    'ORD-ONE',
    'ORD-TWICE',
    'ord-one',
    'ORD-NONE',
    'ORD-KNOWN',
  ]);
  const onlyPrimary = harness({
    lines: LINES.filter((l) => l.row_number >= 6 && l.row_number < 8),
  });
  await onlyPrimary.run();
  assert.equal(onlyPrimary.calls.sql.length, 1, 'no secondary read without a primary miss');
});

test('AC-MAT-02-08 a secondary match outside the warehouse grant refuses the run; corrupt ids fail', async () => {
  const lines = [LINES[0]];
  const scoped = harness({ warehouses: ['WH-B'], lines });
  assert.deepEqual(await failure(scoped.run()), [403, 'FORBIDDEN']);
  assert.equal(scoped.calls.created.length + scoped.calls.audit.length, 0);
  const granted = harness({ warehouses: ['WH-A'], lines });
  assert.equal((await granted.run()).data.counts.MATCHED, 1);
  assert.deepEqual(granted.calls.sweeps, [{ afterCommit: true, parameters: [SHOP, ACCOUNT, 200] }]);
  assert.deepEqual(scoped.calls.sweeps, []);
  for (const bad of [' ORD-ONE', '', 'A\u0007B', 'x'.repeat(129)]) {
    const h = harness({ lines: [{ ...LINES[0], source_order_id: bad }] });
    assert.deepEqual(await failure(h.run()), [500, 'INTERNAL_ERROR'], JSON.stringify(bad));
    assert.equal(h.calls.created.length, 0);
  }
  assert.equal(lineSourceOrderId(undefined), null);
});

test('AC-MAT-02-09 the secondary read is bound to shop and account, chunked and capped', async () => {
  const many = Array.from({ length: 1001 }, (_, i) => ({
    row_number: i + 1,
    waybill: `X${i}`,
    source_order_id: `ORD-${i}`,
  }));
  const { run, calls } = harness({ lines: many, orders: [] });
  await run();
  const reads = calls.sql.filter((q) => q.text.includes('order_code = ANY'));
  assert.deepEqual(
    reads.map((q) => [q.values[0], q.values[1], q.values[2].length, q.values[3]]),
    [
      [SHOP, ACCOUNT, 1000, 21],
      [SHOP, ACCOUNT, 1, 21],
    ]
  );
  const primary = [
    {
      row_number: 1,
      waybill: 'X1',
      normalization_version: 1,
      rule: 'PRIMARY_EXACT' as const,
      status: 'NO_MATCH' as const,
      reason: 'NO_CANDIDATE' as const,
      shipment_id: null,
    },
  ];
  const ids = ['ORD-1'];
  assert.deepEqual(secondaryLookupIds(primary, ids), ['ORD-1']);
  const capped = Array.from({ length: 21 }, (_, i) => byOrder(i + 10, 'ORD-1'));
  capped.slice(1).forEach((c) => (c.order_code = 'ORD-1 '));
  const [wide] = await decideStatementLines(primary, ids, capped);
  assert.equal(wide.status, 'MATCHED', 'rows the database returned but not byte-equal never count');
  capped.forEach((c) => (c.order_code = 'ORD-1'));
  const [over] = await decideStatementLines(primary, ids, capped);
  assert.deepEqual([over.status, over.shipment_id], ['AMBIGUOUS', null]);
});
