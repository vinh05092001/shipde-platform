import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { registerWeightCheckGuard, rewriteWeightCheckPath } from './weight-check-guard';
import {
  WEIGHT_OUTCOMES,
  weightCheckView,
  weightResult,
  type StoredWeightFinding,
} from './weight-check-rules';
import { WeightCheckService } from './weight-check.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SHIP = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const MIGRATION = join(
  __dirname,
  '../../../../prisma/migrations/20261204190000_feat_aud_04_weight_findings/migration.sql'
);
const ship = (n: number, declared_weight_g: number, warehouse_id = 'WH-A') => ({
  id: SHIP(n),
  tracking_code: `GH${n}`,
  declared_weight_g,
  branch_id: null,
  warehouse_id,
});
const stored = (n: number, outcome: string, x: Partial<StoredWeightFinding> = {}) => ({
  row_number: n,
  waybill: `GH${n}`,
  shipment_id: SHIP(n),
  outcome,
  carrier_weight_g: 800,
  declared_weight_g: 500,
  excess_weight_g: 300,
  created_by: USER,
  created_at: new Date('2026-12-04T09:00:00.000Z'),
  ...x,
});

test('AC-AUD-04-01 carrier weight above the declared weight is suspected, with no money', () => {
  const s = { id: SHIP(1), declared_weight_g: 500 };
  assert.deepEqual(weightResult(800, s), {
    shipment_id: SHIP(1),
    outcome: 'WEIGHT_SUSPECTED',
    declared_weight_g: 500,
    excess_weight_g: 300,
  });
  assert.equal(weightResult(501, s).outcome, 'WEIGHT_SUSPECTED', 'one gram over is suspected');
  assert.equal(weightResult(500, s).outcome, 'WITHIN_DECLARED');
  assert.deepEqual(weightResult(300, s).excess_weight_g, -200, 'lighter is within declared');
  const keys = Object.keys(weightResult(800, s)).join();
  assert.equal(/vnd|amount|fee/.test(keys), false, 'the weight finding never carries money');
});

test('AC-AUD-04-02 a missing shipment, carrier weight or declared weight is never compared', () => {
  assert.deepEqual(weightResult(800, undefined), {
    shipment_id: null,
    outcome: 'NO_SHIPMENT',
    declared_weight_g: null,
    excess_weight_g: null,
  });
  const s = { id: SHIP(2), declared_weight_g: 500 };
  assert.deepEqual(weightResult(null, s), {
    shipment_id: SHIP(2),
    outcome: 'UNVERIFIABLE',
    declared_weight_g: 500,
    excess_weight_g: null,
  });
  for (const declared of [0, -1]) {
    const r = weightResult(800, { id: SHIP(3), declared_weight_g: declared });
    assert.equal(r.outcome, 'UNVERIFIABLE', `declared ${declared}`);
    assert.equal(r.declared_weight_g, null);
  }
});

test('AC-AUD-04-01 view counts every outcome, lists suspected lines only and fails closed', () => {
  const rows = [
    stored(1, 'WITHIN_DECLARED', { carrier_weight_g: 500, excess_weight_g: 0 }),
    ...Array.from({ length: 101 }, (_, i) => stored(i + 2, 'WEIGHT_SUSPECTED')),
    stored(200, 'NO_SHIPMENT', {
      shipment_id: null,
      declared_weight_g: null,
      excess_weight_g: null,
    }),
  ];
  const view = weightCheckView({ id: IMPORT, carrier_account_id: ACCOUNT }, rows);
  assert.deepEqual(view.counts, {
    WITHIN_DECLARED: 1,
    WEIGHT_SUSPECTED: 101,
    NO_SHIPMENT: 1,
    UNVERIFIABLE: 0,
  });
  assert.equal(view.line_count, 103);
  assert.equal(view.findings.length, 100);
  assert.equal(view.findings_truncated, true);
  assert.equal(view.findings[0].excess_weight_g, 300);
  const corrupt = (e: CanonicalApiException) => e.getStatus() === 500 && !e.retryable;
  assert.throws(() => weightCheckView({ id: IMPORT, carrier_account_id: ACCOUNT }, []), corrupt);
  const bad = [stored(1, 'WEIGHT_SUSPECTED', { excess_weight_g: null })];
  assert.throws(() => weightCheckView({ id: IMPORT, carrier_account_id: ACCOUNT }, bad), corrupt);
  const unknown = [stored(1, 'COD_SHORT')];
  assert.throws(
    () => weightCheckView({ id: IMPORT, carrier_account_id: ACCOUNT }, unknown),
    corrupt
  );
});

test('AC-AUD-04-02 the stored outcome CHECK lists exactly the outcomes the code writes', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  const m = /"outcome" IN \(([^)]*)\)/.exec(sql);
  assert.ok(m);
  const listed = [...m[1].matchAll(/'([A-Z_]+)'/g)].map((v) => v[1]).sort();
  assert.deepEqual(listed, [...WEIGHT_OUTCOMES].sort());
});

test('AC-AUD-04-05 the path guard rewrites an undecodable id and refuses any body', () => {
  const path = (id: string) => `/api/v1/carrier-statements/imports/${id}/weight-findings`;
  assert.equal(rewriteWeightCheckPath(path('%FF')), path('invalid'));
  assert.equal(rewriteWeightCheckPath(path('%41')), path('%41'));
  let mw: (req: any, res: any, next: () => void) => void = () => {};
  registerWeightCheckGuard({ use: (fn: typeof mw) => (mw = fn) });
  const call = (headers: Record<string, string>, method = 'POST') => {
    const out = { status: 0, body: '', next: false };
    const req = { method, url: path(IMPORT), headers, resume() {} };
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
  assert.equal(call({ 'content-length': '2' }, 'GET').next, true, 'other methods are untouched');
});

type Fixture = {
  role?: string;
  scopes?: { store: string[]; warehouse: string[] };
  status?: string;
  stored?: StoredWeightFinding[];
  shipments?: ReturnType<typeof ship>[];
};

function harness(f: Fixture) {
  const calls: Record<string, any[]> = { created: [], audit: [], shipWhere: [] };
  let saved: StoredWeightFinding[] = [];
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
    weightFinding: {
      findMany: async () => (calls.created.length ? saved : (f.stored ?? [])),
      createMany: async ({ data }: any) => {
        calls.created.push(...data);
        saved = data.map((d: any) => ({ ...d, created_at: new Date() }));
      },
    },
    carrierStatementImportLine: {
      findMany: async () => [
        { row_number: 1, waybill: 'GH1', charged_weight_g: 500 },
        { row_number: 2, waybill: 'GH2', charged_weight_g: 1200 },
        { row_number: 3, waybill: 'GH3', charged_weight_g: null },
        { row_number: 4, waybill: 'GH9', charged_weight_g: 100 },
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
    new WeightCheckService(db, rbac).run(actor, id, correlation);
  return { run, calls };
}

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => 0,
    (e: CanonicalApiException) => [e.getStatus(), e.code]
  );

test('AC-AUD-04-03 the first run stores one result per line, matched on the import account', async () => {
  const { run, calls } = harness({ shipments: [ship(1, 500), ship(2, 1000), ship(3, 400)] });
  const out = await run();
  assert.equal(out.created, true);
  assert.deepEqual(
    calls.created.map((c) => [c.row_number, c.outcome, c.carrier_weight_g, c.merchant_id]),
    [
      [1, 'WITHIN_DECLARED', 500, SHOP],
      [2, 'WEIGHT_SUSPECTED', 1200, SHOP],
      [3, 'UNVERIFIABLE', null, SHOP],
      [4, 'NO_SHIPMENT', 100, SHOP],
    ]
  );
  assert.deepEqual(calls.shipWhere[0], {
    merchant_id: SHOP,
    tracking_code: { in: ['GH1', 'GH2', 'GH3', 'GH9'] },
    carrier_account_id: ACCOUNT,
  });
  assert.equal(out.data.findings.length, 1);
  assert.equal(out.data.findings[0].excess_weight_g, 200);
  assert.equal(calls.audit[0].action, 'carrier_statement_import.weight_checked');
  assert.equal(calls.audit[0].new_value.counts.WEIGHT_SUSPECTED, 1);
  assert.equal(calls.audit[0].reason, null, 'a non-UUID correlation id is never stored');
  assert.equal(/GH[0-9]/.test(JSON.stringify(calls.audit)), false, 'no waybill in the audit row');
});

test('AC-AUD-04-04 a stored check is returned unchanged; BLOCKED, foreign and malformed refuse', async () => {
  const first = harness({ shipments: [ship(2, 1000)] });
  const done = await first.run();
  const replay = harness({
    shipments: [ship(2, 1000)],
    stored: first.calls.created.map((c) => ({ ...c, created_at: new Date(done.data.checked_at) })),
  });
  const out = await replay.run();
  assert.equal(out.created, false);
  assert.equal(replay.calls.created.length, 0, 'nothing is written twice');
  assert.deepEqual(out.data, done.data);
  assert.deepEqual(await failure(harness({ status: 'BLOCKED' }).run()), [409, 'IMPORT_NOT_STAGED']);
  assert.deepEqual(await failure(harness({}).run('invalid')), [404, 'RESOURCE_NOT_FOUND']);
  assert.deepEqual(await failure(harness({}).run(SHIP(7))), [404, 'RESOURCE_NOT_FOUND']);
  const admin = harness({ role: 'PLATFORM_ADMIN' });
  assert.deepEqual(await failure(admin.run()), [404, 'RESOURCE_NOT_FOUND']);
});

test('AC-AUD-04-05 a shipment outside the warehouse grant refuses the whole check', async () => {
  const shipments = [ship(1, 500, 'WH-A'), ship(2, 1000, 'WH-B')];
  const scopes = { store: ['*'], warehouse: ['WH-A'] };
  const denied = harness({ shipments, scopes });
  assert.deepEqual(await failure(denied.run()), [403, 'FORBIDDEN']);
  assert.equal(denied.calls.created.length, 0, 'nothing is stored');
  assert.equal((await harness({ shipments: [shipments[0]], scopes }).run()).created, true);
  const replay = harness({ shipments, scopes, stored: [stored(2, 'WEIGHT_SUSPECTED')] });
  assert.deepEqual(await failure(replay.run()), [403, 'FORBIDDEN']);
});
