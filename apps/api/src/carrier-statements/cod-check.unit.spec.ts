import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { registerCodCheckGuard, rewriteCodCheckPath } from './cod-check-guard';
import { codCheckView, codResult, vnd, type StoredFinding } from './cod-check-rules';
import { CodCheckService } from './cod-check.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SHIP = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const ship = (n: number, current_status: string, cod_amount: bigint, warehouse_id = 'WH-A') => ({
  id: SHIP(n),
  tracking_code: `GH${n}`,
  current_status,
  cod_amount,
  branch_id: null,
  warehouse_id,
});

test('AC-AUD-02-01 outcomes: delivered compares the shipment COD, returns expect none', () => {
  const delivered = { id: SHIP(1), current_status: 'DELIVERED', cod_amount: 150000n };
  assert.equal(codResult(150000n, delivered).outcome, 'MATCHED');
  assert.deepEqual(codResult(120000n, delivered), {
    shipment_id: SHIP(1),
    shipment_status: 'DELIVERED',
    outcome: 'COD_SHORT',
    expected_cod_vnd: 150000n,
    difference_vnd: -30000n,
    suspected_amount_vnd: 30000n,
  });
  assert.equal(codResult(150001n, delivered).outcome, 'COD_OVER');
  const returned = { ...delivered, current_status: 'RETURNED' };
  assert.equal(codResult(0n, returned).outcome, 'MATCHED');
  assert.equal(codResult(150000n, returned).outcome, 'COD_OVER', 'COD reported on a return');
  assert.equal(codResult(0n, { ...delivered, current_status: 'CANCELLED' }).expected_cod_vnd, 0n);
});

test('AC-AUD-02-02 missing or not-final shipments are never compared (BR-AUD-02)', () => {
  assert.deepEqual(codResult(1000n, undefined), {
    shipment_id: null,
    shipment_status: null,
    outcome: 'NO_SHIPMENT',
    expected_cod_vnd: null,
    difference_vnd: null,
    suspected_amount_vnd: 0n,
  });
  for (const status of ['IN_TRANSIT', 'RETURNING', 'LOST', 'DAMAGED', 'DRAFT']) {
    const r = codResult(1000n, { id: SHIP(2), current_status: status, cod_amount: 1000n });
    assert.equal(r.outcome, 'UNVERIFIABLE', status);
    assert.equal(r.expected_cod_vnd, null);
  }
  const corrupt = { id: SHIP(3), current_status: 'DELIVERED', cod_amount: -1n };
  assert.equal(codResult(0n, corrupt).outcome, 'UNVERIFIABLE', 'a negative stored COD is unusable');
  // Review round 2: a negative stored COD is unusable for every status, not only DELIVERED.
  for (const status of ['RETURNED', 'CANCELLED']) {
    const r = codResult(10000n, { ...corrupt, current_status: status });
    assert.equal(r.outcome, 'UNVERIFIABLE', status);
    assert.equal(r.expected_cod_vnd, null, status);
    assert.equal(r.suspected_amount_vnd, 0n, status);
  }
});

test('AC-AUD-02-01 view counts every outcome, lists only COD findings and fails closed on money', () => {
  const at = new Date('2026-12-03T09:00:00.000Z');
  const row = (n: number, outcome: string, extra: Partial<StoredFinding> = {}): StoredFinding => ({
    row_number: n,
    waybill: `GH${n}`,
    shipment_id: SHIP(n),
    shipment_status: 'DELIVERED',
    outcome,
    carrier_cod_vnd: 0n,
    expected_cod_vnd: 5n,
    difference_vnd: -5n,
    suspected_amount_vnd: 5n,
    created_by: USER,
    created_at: at,
    ...extra,
  });
  const rows = [
    row(1, 'MATCHED', { carrier_cod_vnd: 5n, difference_vnd: 0n, suspected_amount_vnd: 0n }),
    ...Array.from({ length: 101 }, (_, i) => row(i + 2, 'COD_SHORT')),
  ];
  rows.push(row(200, 'NO_SHIPMENT', { shipment_id: null }));
  const view = codCheckView({ id: IMPORT, carrier_account_id: ACCOUNT }, rows);
  assert.deepEqual(view.counts, {
    MATCHED: 1,
    COD_SHORT: 101,
    COD_OVER: 0,
    NO_SHIPMENT: 1,
    UNVERIFIABLE: 0,
  });
  assert.equal(view.line_count, 103);
  assert.equal(view.findings.length, 100);
  assert.equal(view.findings_truncated, true);
  assert.equal(view.findings[0].difference_vnd, -5);
  assert.equal(view.checked_at, at.toISOString());
  assert.throws(
    () => vnd(2n ** 53n),
    (e: CanonicalApiException) => e.getStatus() === 500 && !e.retryable
  );
  assert.throws(() => vnd(-1n), CanonicalApiException);
  assert.equal(vnd(-7n, true), -7);
});

test('AC-AUD-02-02 a stored finding with broken arithmetic is never shown as a COD amount', () => {
  const at = new Date('2026-12-03T09:00:00.000Z');
  const row = (n: number, extra: Partial<StoredFinding>): StoredFinding => ({
    row_number: n,
    waybill: `GH${n}`,
    shipment_id: SHIP(n),
    shipment_status: 'DELIVERED',
    outcome: 'COD_OVER',
    carrier_cod_vnd: 100n,
    expected_cod_vnd: 90n,
    difference_vnd: 10n,
    suspected_amount_vnd: 10n,
    created_by: USER,
    created_at: at,
    ...extra,
  });
  const rows = [
    row(1, {}),
    row(2, { difference_vnd: null, suspected_amount_vnd: 0n }),
    row(3, { expected_cod_vnd: null }),
    row(4, { shipment_id: null }),
    row(5, { difference_vnd: 20n, suspected_amount_vnd: 20n }),
    row(6, { suspected_amount_vnd: 0n }),
    row(7, { outcome: 'COD_SHORT' }),
    row(8, { outcome: 'MATCHED' }),
  ];
  const view = codCheckView({ id: IMPORT, carrier_account_id: ACCOUNT }, rows);
  assert.deepEqual(view.counts, {
    MATCHED: 0,
    COD_SHORT: 0,
    COD_OVER: 1,
    NO_SHIPMENT: 0,
    UNVERIFIABLE: 7,
  });
  assert.equal(view.line_count, 8);
  assert.deepEqual(
    view.findings.map((f) => f.row_number),
    [1]
  );
  assert.equal(view.findings_truncated, false);
});

test('AC-AUD-02-02 a stored compared row with a non-final status is never shown (review mq2)', () => {
  const at = new Date('2026-12-03T09:00:00.000Z');
  const row = (n: number, shipment_status: string, expected = 0n): StoredFinding => ({
    row_number: n,
    waybill: `GH${n}`,
    shipment_id: SHIP(n),
    shipment_status,
    outcome: 'COD_OVER',
    carrier_cod_vnd: 10000n,
    expected_cod_vnd: expected,
    difference_vnd: 10000n - expected,
    suspected_amount_vnd: 10000n - expected,
    created_by: USER,
    created_at: at,
  });
  const rows = [
    row(1, 'DELIVERED'),
    row(2, 'RETURNED'),
    row(3, 'CANCELLED'),
    row(4, 'IN_TRANSIT'),
    row(5, 'LOST'),
    row(6, 'RETURNED', 5000n),
  ];
  const view = codCheckView({ id: IMPORT, carrier_account_id: ACCOUNT }, rows);
  assert.equal(view.counts.COD_OVER, 3);
  assert.equal(view.counts.UNVERIFIABLE, 3);
  assert.deepEqual(
    view.findings.map((f) => [f.row_number, f.shipment_status]),
    [
      [1, 'DELIVERED'],
      [2, 'RETURNED'],
      [3, 'CANCELLED'],
    ]
  );
});

test('AC-AUD-02-05 the path guard rewrites an undecodable id and refuses any body', () => {
  assert.equal(
    rewriteCodCheckPath('/api/v1/carrier-statements/imports/%FF/cod-findings'),
    '/api/v1/carrier-statements/imports/invalid/cod-findings'
  );
  assert.equal(
    rewriteCodCheckPath('/api/v1/carrier-statements/imports/%41/cod-findings'),
    '/api/v1/carrier-statements/imports/%41/cod-findings'
  );
  let mw: (req: any, res: any, next: () => void) => void = () => {};
  registerCodCheckGuard({ use: (fn: typeof mw) => (mw = fn) });
  const call = (headers: Record<string, string>, method = 'POST') => {
    const out = { status: 0, body: '', next: false };
    const req = {
      method,
      url: `/api/v1/carrier-statements/imports/${IMPORT}/cod-findings`,
      headers,
      resume() {},
    };
    const res = { writeHead: (s: number) => (out.status = s), end: (b: string) => (out.body = b) };
    mw(req, res, () => (out.next = true));
    return out;
  };
  assert.equal(call({ 'content-length': '00' }).next, true, '00 is an empty body');
  assert.equal(call({}).next, true);
  const refused = call({ 'content-length': '2' });
  assert.equal(refused.status, 400);
  assert.equal(JSON.parse(refused.body).error.fields[0].code, 'NOT_ALLOWED');
  assert.equal(call({ 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(call({ 'content-length': '2' }, 'PUT').next, true, 'other methods are untouched');
});

type Fixture = {
  role?: string;
  scopes?: { store: string[]; warehouse: string[] };
  status?: string;
  stored?: StoredFinding[];
  shipments?: ReturnType<typeof ship>[];
};

function harness(f: Fixture) {
  const calls: Record<string, any[]> = { created: [], audit: [], importWhere: [], shipWhere: [] };
  let saved: StoredFinding[] = [];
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
      findFirst: async (q: any) => {
        calls.importWhere.push(q.where);
        return q.where.merchant_id === SHOP && q.where.id === IMPORT
          ? { id: IMPORT, carrier_account_id: ACCOUNT, status: f.status ?? 'STAGED' }
          : null;
      },
    },
    codFinding: {
      findMany: async () => (calls.created.length ? saved : (f.stored ?? [])),
      createMany: async ({ data }: any) => {
        calls.created.push(...data);
        saved = data.map((d: any) => ({ ...d, created_at: new Date() }));
      },
    },
    carrierStatementImportLine: {
      findMany: async () => [
        { row_number: 1, waybill: 'GH1', cod_vnd: 150000n },
        { row_number: 2, waybill: 'GH2', cod_vnd: 90000n },
        { row_number: 3, waybill: 'GH9', cod_vnd: 10n },
      ],
    },
    shipment: {
      findMany: async (q: any) => {
        calls.shipWhere.push(q.where);
        const all = f.shipments ?? [];
        return q.where.id ? all.filter((s) => q.where.id.in.includes(s.id)) : all;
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
  const run = (id = IMPORT, correlation = 'not-a-uuid') =>
    new CodCheckService(db, rbac).run(actor, id, correlation);
  return { run, calls };
}

test('AC-AUD-02-03 the first run stores one result per line, matched on the import account', async () => {
  const shipments = [ship(1, 'DELIVERED', 150000n), ship(2, 'DELIVERED', 100000n)];
  const { run, calls } = harness({ shipments });
  const out = await run();
  assert.equal(out.created, true);
  assert.deepEqual(
    calls.created.map((c) => [c.row_number, c.outcome, c.merchant_id]),
    [
      [1, 'MATCHED', SHOP],
      [2, 'COD_SHORT', SHOP],
      [3, 'NO_SHIPMENT', SHOP],
    ]
  );
  assert.deepEqual(calls.shipWhere[0], {
    merchant_id: SHOP,
    tracking_code: { in: ['GH1', 'GH2', 'GH9'] },
    carrier_account_id: ACCOUNT,
  });
  assert.equal(out.data.findings[0].suspected_amount_vnd, 10000);
  assert.deepEqual(calls.audit[0].new_value.counts.COD_SHORT, 1);
  assert.equal(calls.audit[0].reason, null, 'a non-UUID correlation id is never stored');
  assert.equal(JSON.stringify(calls.audit).includes('GH'), false, 'no waybill in the audit row');
});

test('AC-AUD-02-04 a stored check is returned unchanged; BLOCKED, foreign and malformed ids refuse', async () => {
  const first = harness({ shipments: [ship(1, 'DELIVERED', 150000n)] });
  const done = await first.run();
  const replay = harness({
    shipments: [ship(1, 'DELIVERED', 150000n)],
    stored: first.calls.created.map((c) => ({ ...c, created_at: new Date(done.data.checked_at) })),
  });
  const out = await replay.run();
  assert.equal(out.created, false);
  assert.equal(replay.calls.created.length, 0, 'nothing is written twice');
  assert.deepEqual(out.data.counts, done.data.counts);

  const status = async (p: Promise<unknown>) =>
    p.then(
      () => 0,
      (e: CanonicalApiException) => [e.getStatus(), e.code]
    );
  assert.deepEqual(await status(harness({ status: 'BLOCKED' }).run()), [409, 'IMPORT_NOT_STAGED']);
  assert.deepEqual(await status(harness({}).run('invalid')), [404, 'RESOURCE_NOT_FOUND']);
  assert.deepEqual(await status(harness({}).run(SHIP(7))), [404, 'RESOURCE_NOT_FOUND']);
  assert.deepEqual(await status(harness({ role: 'PLATFORM_ADMIN' }).run()), [
    404,
    'RESOURCE_NOT_FOUND',
  ]);
});

test('AC-AUD-02-05 a shipment outside the warehouse grant refuses the whole check', async () => {
  const shipments = [ship(1, 'DELIVERED', 150000n, 'WH-A'), ship(2, 'DELIVERED', 1n, 'WH-B')];
  const scopes = { store: ['*'], warehouse: ['WH-A'] };
  const denied = harness({ shipments, scopes });
  await assert.rejects(denied.run(), (e: CanonicalApiException) => e.getStatus() === 403);
  assert.equal(denied.calls.created.length, 0, 'nothing is stored');
  const inScope = harness({ shipments: [shipments[0]], scopes });
  assert.equal((await inScope.run()).created, true);
  const replay = harness({
    shipments,
    scopes,
    stored: [
      {
        row_number: 1,
        waybill: 'GH2',
        shipment_id: SHIP(2),
        shipment_status: 'DELIVERED',
        outcome: 'MATCHED',
        carrier_cod_vnd: 1n,
        expected_cod_vnd: 1n,
        difference_vnd: 0n,
        suspected_amount_vnd: 0n,
        created_by: USER,
        created_at: new Date(),
      },
    ],
  });
  await assert.rejects(replay.run(), (e: CanonicalApiException) => e.getStatus() === 403);
});
