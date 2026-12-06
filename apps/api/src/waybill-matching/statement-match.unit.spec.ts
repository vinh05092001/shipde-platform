import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { registerStatementMatchGuard, rewriteStatementMatchPath } from './statement-match-guard';
import {
  NORMALIZED_TRACKING_SQL,
  TRIM_SQL_LITERAL,
  decideLines,
  statementMatchView,
  type LineCandidate,
} from './statement-match-rules';
import { StatementMatchService } from './statement-match.service';
import { WAYBILL_TRIM_CHARS } from './waybill-match';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SHIP = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const MIGRATION = join(
  __dirname,
  '../../../../prisma/migrations/20261205130000_feat_mat_01_waybill_match_results/migration.sql'
);

const cand = (n: number, tracking_code: string, warehouse_id = 'WH-A'): LineCandidate => ({
  id: SHIP(n),
  tracking_code,
  branch_id: null,
  warehouse_id,
  normalized: tracking_code.trim().toUpperCase(),
});
const LINES = [
  { row_number: 1, waybill: 'GH1' },
  { row_number: 2, waybill: 'GH2' },
  { row_number: 3, waybill: 'GH3' },
];
const CANDIDATES = [cand(1, ' gh1\t'), cand(3, 'GH3'), cand(4, 'gh3')];

test('AC-MAT-01-07 each line gets the primary exact decision, rule and normalization version', () => {
  const out = decideLines(LINES, CANDIDATES);
  assert.deepEqual(
    out.map((r) => [
      r.row_number,
      r.status,
      r.reason,
      r.shipment_id,
      r.rule,
      r.normalization_version,
    ]),
    [
      [1, 'MATCHED', null, SHIP(1), 'PRIMARY_EXACT', 1],
      [2, 'NO_MATCH', 'NO_CANDIDATE', null, 'PRIMARY_EXACT', 1],
      [3, 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null, 'PRIMARY_EXACT', 1],
    ]
  );
  // A database row whose code is not a v1 waybill at all is never a match (app-side re-check).
  const odd = { ...cand(5, 'GH 9'), normalized: 'GH9' };
  assert.equal(decideLines([{ row_number: 1, waybill: 'GH9' }], [odd])[0].status, 'NO_MATCH');
});

test('AC-MAT-01-07 more than 20 candidates for one code is AMBIGUOUS, never a pick', () => {
  const many = Array.from({ length: 21 }, (_, i) => ({
    ...cand(i + 10, `X${i}`),
    normalized: 'GH7',
  }));
  many[0] = cand(9, 'gh7');
  const [r] = decideLines([{ row_number: 1, waybill: 'GH7' }], many);
  assert.equal(r.status, 'AMBIGUOUS');
  assert.equal(r.shipment_id, null);
  assert.equal(
    decideLines([{ row_number: 1, waybill: 'GH7' }], many.slice(0, 20))[0].status,
    'MATCHED'
  );
});

test('AC-MAT-01-11 the index expression in the migration is the query expression exactly', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  assert.ok(sql.includes(`(${NORMALIZED_TRACKING_SQL})`), 'migration spells the same expression');
  const decoded = TRIM_SQL_LITERAL.slice(2, -1).replace(/\\u([0-9A-F]{4})/g, (_, h) =>
    String.fromCharCode(Number.parseInt(h, 16))
  );
  assert.equal(decoded, WAYBILL_TRIM_CHARS, 'the literal is the D2 trim set');
  assert.match(sql, /"waybill_match_results_import_id_row_number_key"/);
  assert.match(sql, /COALESCE\(CASE "status"/, 'a NULL reason cannot slip past the CHECK');
});

test('AC-MAT-01-09 the guard rewrites an undecodable id and refuses a body without reading it', () => {
  const path = (id: string) => `/api/v1/carrier-statements/imports/${id}/waybill-matches`;
  assert.equal(rewriteStatementMatchPath(path('%FF')), path('invalid'));
  assert.equal(rewriteStatementMatchPath(path(IMPORT)), path(IMPORT));
  assert.equal(rewriteStatementMatchPath('/api/v1/other/%FF'), '/api/v1/other/%FF');
  let mw: any;
  registerStatementMatchGuard({ use: (fn: any) => (mw = fn) });
  const call = (headers: Record<string, string>, method = 'POST') => {
    const out = { status: 0, body: '', next: false };
    const req = { method, url: path(IMPORT), headers, resume() {} };
    const res = { writeHead: (s: number) => (out.status = s), end: (b: string) => (out.body = b) };
    mw(req, res, () => (out.next = true));
    return out;
  };
  assert.equal(call({}).next, true);
  assert.equal(call({ 'content-length': '0' }).next, true);
  const refused = call({ 'content-length': '2' });
  assert.equal(refused.status, 400);
  assert.equal(JSON.parse(refused.body).error.fields[0].code, 'NOT_ALLOWED');
  assert.equal(call({ 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(call({ 'content-length': '2' }, 'GET').next, true, 'other methods are untouched');
});

type Fixture = {
  warehouses?: string[];
  status?: string;
  stored?: any[];
  candidates?: LineCandidate[];
  lines?: { row_number: number; waybill: string }[];
  race?: number;
  raceReplay?: boolean;
  sweepError?: Error;
};

function harness(f: Fixture) {
  const calls: Record<string, any[]> = { created: [], audit: [], sql: [], sweeps: [] };
  let saved: any[] = [];
  let races = f.race ?? 0;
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
      findFirst: async (q: any) =>
        q.where.merchant_id === SHOP && q.where.id === IMPORT
          ? { id: IMPORT, carrier_account_id: ACCOUNT, status: f.status ?? 'STAGED' }
          : null,
    },
    waybillMatchResult: {
      findMany: async () => (calls.created.length ? saved : (f.stored ?? [])),
      createMany: async ({ data }: any) => {
        if (races-- > 0) {
          if (f.raceReplay) {
            saved = data.map((d: any) => ({ ...d, created_at: new Date('2026-12-04T09:00:00Z') }));
            f.stored = saved;
          }
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        calls.created.push(...data);
        saved = data.map((d: any) => ({ ...d, created_at: new Date('2026-12-04T09:00:00Z') }));
      },
    },
    carrierStatementImportLine: { findMany: async () => f.lines ?? LINES },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = Prisma.sql(strings, ...values);
      calls.sql.push({ text: q.sql, values: q.values });
      return f.candidates ?? CANDIDATES;
    },
    shipment: {
      findMany: async (q: any) =>
        (f.candidates ?? CANDIDATES).filter((c) => q.where.id.in.includes(c.id)),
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
      if (f.sweepError) throw f.sweepError;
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
  const run = (id = IMPORT, correlation = 'not-a-uuid') =>
    new StatementMatchService(db, rbac).run(actor, id, correlation);
  return { run, calls };
}

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => 0,
    (e: CanonicalApiException) => [e.getStatus(), e.code]
  );

test('AC-MAT-01-07 the first run stores one result per line on the import account, audit counts only', async () => {
  const { run, calls } = harness({});
  const out = await run();
  assert.equal(out.created, true);
  assert.deepEqual(
    calls.created.map((c) => [c.row_number, c.status, c.merchant_id, c.import_id, c.created_by]),
    [
      [1, 'MATCHED', SHOP, IMPORT, USER],
      [2, 'NO_MATCH', SHOP, IMPORT, USER],
      [3, 'AMBIGUOUS', SHOP, IMPORT, USER],
    ]
  );
  const [query] = calls.sql;
  assert.deepEqual(query.values.slice(0, 2), [SHOP, ACCOUNT], 'one shop and the import account');
  assert.deepEqual(query.values[2], ['GH1', 'GH2', 'GH3']);
  assert.ok(query.text.includes(NORMALIZED_TRACKING_SQL), 'the indexed constant expression');
  assert.deepEqual(out.data.counts, { MATCHED: 1, NO_MATCH: 1, AMBIGUOUS: 1 });
  assert.equal(out.data.line_count, 3);
  assert.equal(out.data.normalization_version, 1);
  assert.equal(calls.audit[0].action, 'carrier_statement_import.waybills_matched');
  assert.equal(calls.audit[0].reason, null, 'a non-UUID correlation id is never stored');
  assert.equal(/GH[0-9]|5555/.test(JSON.stringify(calls.audit)), false, 'no waybill or shipment');
});

test('AC-MAT-01-08 a stored run is returned unchanged; a lost race is retried, then 409', async () => {
  const first = harness({});
  const done = await first.run();
  const replay = harness({
    stored: first.calls.created.map((c) => ({ ...c, created_at: new Date(done.data.matched_at) })),
  });
  const again = await replay.run();
  assert.equal(again.created, false);
  assert.deepEqual(again.data, done.data);
  assert.equal(
    replay.calls.created.length + replay.calls.audit.length + replay.calls.sql.length,
    0
  );
  const raced = harness({ race: 1 });
  assert.equal((await raced.run()).created, true, 'one lost race is retried');
  assert.deepEqual(await failure(harness({ race: 3 }).run()), [409, 'CONFLICT']);
});

test('AC-MAT-01-09 BLOCKED, foreign and malformed imports are refused before any line is read', async () => {
  const blocked = harness({ status: 'BLOCKED' });
  assert.deepEqual(await failure(blocked.run()), [409, 'IMPORT_NOT_STAGED']);
  for (const id of ['not-a-uuid', 'invalid', SHIP(1)]) {
    const h = harness({});
    assert.deepEqual(await failure(h.run(id)), [404, 'RESOURCE_NOT_FOUND'], id);
    assert.equal(h.calls.sql.length + h.calls.created.length, 0);
  }
});

test('AC-MAT-01-10 a matched shipment outside the warehouse grant refuses the run, nothing stored', async () => {
  const scoped = harness({ warehouses: ['WH-B'], candidates: [cand(1, 'GH1', 'WH-A')] });
  assert.deepEqual(await failure(scoped.run()), [403, 'FORBIDDEN']);
  assert.equal(scoped.calls.created.length + scoped.calls.audit.length, 0);
  const inScope = harness({ warehouses: ['WH-A'], candidates: [cand(1, 'GH1', 'WH-A')] });
  assert.equal((await inScope.run()).data.counts.MATCHED, 1);
  const stored = inScope.calls.created.map((c) => ({ ...c, created_at: new Date() }));
  const reread = harness({ warehouses: ['WH-B'], candidates: [cand(1, 'GH1', 'WH-A')], stored });
  assert.deepEqual(await failure(reread.run()), [403, 'FORBIDDEN'], 'a stored match is re-scoped');
});

test('AC-MAT-01-07 the view refuses a corrupt stored status', () => {
  const row = {
    status: 'MATCHED',
    normalization_version: 1,
    created_by: USER,
    created_at: new Date(),
  };
  assert.equal(
    statementMatchView({ id: IMPORT, carrier_account_id: ACCOUNT }, [row]).counts.MATCHED,
    1
  );
  assert.throws(() => statementMatchView({ id: IMPORT, carrier_account_id: ACCOUNT }, []));
  assert.throws(() =>
    statementMatchView({ id: IMPORT, carrier_account_id: ACCOUNT }, [{ ...row, status: 'X' }])
  );
});

test('AC-MIS-02-21 a committed automatic match with persisted MATCHED rows sweeps that shop and account after commit', async () => {
  const first = harness({});
  const done = await first.run();
  assert.equal(done.created, true);
  assert.equal(done.data.counts.MATCHED, 1);
  assert.deepEqual(first.calls.sweeps, [{ afterCommit: true, parameters: [SHOP, ACCOUNT, 200] }]);

  // Stored replay: no new persisted facts, no sweep.
  const replay = harness({
    stored: first.calls.created.map((c) => ({ ...c, created_at: new Date(done.data.matched_at) })),
  });
  assert.equal((await replay.run()).created, false);
  assert.deepEqual(replay.calls.sweeps, []);

  // Committed run with only NO_MATCH / AMBIGUOUS rows creates no evidence read by MIS-02: no sweep.
  const unmatchedOnly = harness({
    lines: [LINES[1], LINES[2]],
    candidates: [cand(3, 'GH3'), cand(4, 'gh3')],
  });
  const noFacts = await unmatchedOnly.run();
  assert.equal(noFacts.created, true);
  assert.equal(noFacts.data.counts.MATCHED, 0);
  assert.deepEqual(unmatchedOnly.calls.sweeps, []);

  // Retry succeeds on second attempt -> exactly one sweep after commit; lost race -> stored replay -> no sweep.
  const retried = harness({ race: 1 });
  assert.equal((await retried.run()).created, true);
  assert.deepEqual(retried.calls.sweeps, [{ afterCommit: true, parameters: [SHOP, ACCOUNT, 200] }]);

  const lostRace = harness({ race: 1, raceReplay: true });
  assert.equal((await lostRace.run()).created, false);
  assert.deepEqual(lostRace.calls.sweeps, []);

  // Rollbacks and failures never sweep.
  const conflict = harness({ race: 3 });
  assert.deepEqual(await failure(conflict.run()), [409, 'CONFLICT']);
  assert.deepEqual(conflict.calls.sweeps, []);

  const blocked = harness({ status: 'BLOCKED' });
  assert.deepEqual(await failure(blocked.run()), [409, 'IMPORT_NOT_STAGED']);
  assert.deepEqual(blocked.calls.sweeps, []);

  const forbidden = harness({ warehouses: ['WH-B'], candidates: [cand(1, 'GH1', 'WH-A')] });
  assert.deepEqual(await failure(forbidden.run()), [403, 'FORBIDDEN']);
  assert.deepEqual(forbidden.calls.sweeps, []);

  // Sweep failure preserves API outcome and logs no sensitive data.
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (line: string) => logs.push(String(line));
  try {
    const failedSweep = harness({
      sweepError: new Error(`secret-waybill GH1 phone 0901234567 ${SHOP}`),
    });
    const preserved = await failedSweep.run();
    assert.equal(preserved.created, true);
    assert.equal(preserved.data.counts.MATCHED, 1);
    await new Promise((r) => setImmediate(r));
    assert.equal(failedSweep.calls.sweeps.length, 1);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /Scoped missing statement sweep failed/);
    assert.doesNotMatch(logs[0], /secret-waybill|GH1|0901234567/);
    assert.ok(!logs[0].includes(SHOP));
  } finally {
    console.error = originalError;
  }
});
