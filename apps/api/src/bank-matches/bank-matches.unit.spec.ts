import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { BankMatchesService, type MatchActor } from './bank-matches.service';
import {
  hasBody,
  registerExactMatchRouteGuard,
  rewriteExactMatchPath,
} from './exact-match-route-guard';
import {
  countOutcomes,
  decideExactMatches,
  type BankCandidate,
  type BatchHit,
} from './exact-reference-match';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const ACC_A = '11111111-1111-4111-8111-111111111111';
const ACC_B = '22222222-2222-4222-8222-222222222222';
const IMP_A = '33333333-3333-4333-8333-333333333333';
const IMP_B = '44444444-4444-4444-8444-444444444444';
const BANK_IMPORT = '55555555-5555-4555-8555-555555555555';
const MERCHANT = '66666666-6666-4666-8666-666666666666';
const USER = '77777777-7777-4777-8777-777777777777';

const line = (n: number, ref: string, txn = `FT${n}`): BankCandidate => ({
  line_id: `line-${n}`,
  row_number: n,
  transaction_id: txn,
  transfer_reference: ref,
});
const hit = (account: string, ref: string, imp = IMP_A): BatchHit => ({
  carrier_account_id: account,
  batch_ref: ref,
  carrier_statement_import_id: imp,
});

test('AC-BNK-01-01 a reference equal to exactly one in-scope batch matches that batch', () => {
  const decisions = decideExactMatches(
    [line(1, 'GHN-BATCH-7')],
    [hit(ACC_A, 'GHN-BATCH-7'), hit(ACC_A, 'GHN-BATCH-8')],
    new Set([ACC_A]),
    new Set()
  );
  assert.deepEqual(decisions, [
    { candidate: line(1, 'GHN-BATCH-7'), outcome: 'MATCHED', batch: hit(ACC_A, 'GHN-BATCH-7') },
  ]);
});

test('AC-BNK-01-02 only character-for-character equality matches: no case, space or substring', () => {
  const hits = [hit(ACC_A, 'GHN-BATCH-7')];
  const refs = ['ghn-batch-7', ' GHN-BATCH-7', 'GHN-BATCH-7 ', 'CK GHN-BATCH-7', 'GHN-BATCH-70'];
  const decisions = decideExactMatches(
    refs.map((r, i) => line(i + 1, r)),
    hits,
    new Set([ACC_A]),
    new Set()
  );
  assert.deepEqual(
    decisions.map((d) => [d.outcome, d.batch]),
    refs.map(() => ['NO_MATCH', null])
  );
});

test('AC-BNK-01-03 the same reference on two accounts is AMBIGUOUS and never auto-matched', () => {
  const decisions = decideExactMatches(
    [line(1, 'B-1')],
    [hit(ACC_A, 'B-1'), hit(ACC_B, 'B-1', IMP_B)],
    new Set([ACC_A, ACC_B]),
    new Set()
  );
  assert.equal(decisions[0].outcome, 'AMBIGUOUS');
  assert.equal(decisions[0].batch, null);
  // Even when the caller sees only one of the two accounts.
  const partial = decideExactMatches(
    [line(1, 'B-1')],
    [hit(ACC_A, 'B-1'), hit(ACC_B, 'B-1', IMP_B)],
    new Set([ACC_A]),
    new Set()
  );
  assert.equal(partial[0].outcome, 'AMBIGUOUS');
});

test('AC-BNK-01-04 a batch outside the caller scope is NO_MATCH; a linked transaction stays linked', () => {
  const [outside] = decideExactMatches(
    [line(1, 'B-1')],
    [hit(ACC_B, 'B-1')],
    new Set([ACC_A]),
    new Set()
  );
  assert.deepEqual([outside.outcome, outside.batch], ['NO_MATCH', null]);
  const decisions = decideExactMatches(
    [line(1, 'B-1'), line(2, 'B-2'), line(3, 'B-3')],
    [hit(ACC_A, 'B-1'), hit(ACC_A, 'B-2')],
    new Set([ACC_A]),
    new Set(['FT1'])
  );
  assert.deepEqual(
    decisions.map((d) => d.outcome),
    ['ALREADY_MATCHED', 'MATCHED', 'NO_MATCH']
  );
  assert.deepEqual(countOutcomes(decisions), {
    eligible_count: 3,
    matched_count: 1,
    already_matched_count: 1,
    unlinked_count: 0,
    ambiguous_count: 0,
    no_match_count: 1,
  });
});

type Call = { op: string; args: unknown };

function fakeService(opts: { status?: string | null; lines?: unknown[]; hits?: BatchHit[] }) {
  const calls: Call[] = [];
  const tx = {
    productCapability: capabilities,
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      calls.push({ op: sql.includes('FOR NO KEY UPDATE') ? 'lock' : 'batches', args: sql });
      return sql.includes('carrier_statement_import_lines') ? (opts.hits ?? []) : [];
    },
    bankStatementImport: {
      findFirst: async (args: unknown) => {
        calls.push({ op: 'import', args });
        return opts.status ? { id: BANK_IMPORT, status: opts.status } : null;
      },
    },
    bankStatementImportLine: { findMany: async () => opts.lines ?? [] },
    user: {
      findFirst: async () => ({
        role: 'OWNER',
        custom_role_id: null,
        store_scopes: [],
        warehouse_scopes: [],
        carrier_account_scopes: [],
      }),
    },
    carrierAccount: { findMany: async () => [{ id: ACC_A }] },
    bankReferenceMatch: {
      findMany: async () => [],
      createMany: async (args: unknown) => void calls.push({ op: 'create', args }),
    },
    bankReferenceUnlink: { findMany: async () => [] },
    auditLog: { create: async (args: unknown) => void calls.push({ op: 'audit', args }) },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown, options?: unknown) => {
      calls.push({ op: 'transaction', args: options });
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async () => void calls.push({ op: 'authorize', args: null }),
  };
  const service = new BankMatchesService(db as never, rbac as never);
  return { service, calls };
}

const actor = { merchantId: MERCHANT, userId: USER } as MatchActor;

test('AC-BNK-01-05 unknown, malformed and BLOCKED imports are refused after authorization', async () => {
  const missing = fakeService({ status: null });
  await assert.rejects(missing.service.runExactMatch(actor, BANK_IMPORT, 'c'), (e) => {
    assert.ok(e instanceof CanonicalApiException);
    return e.getStatus() === 404 && e.code === 'RESOURCE_NOT_FOUND';
  });
  const malformed = fakeService({ status: 'STAGED' });
  await assert.rejects(malformed.service.runExactMatch(actor, 'invalid', 'c'), (e) => {
    return e instanceof CanonicalApiException && e.getStatus() === 404;
  });
  assert.deepEqual(
    malformed.calls.map((c) => c.op),
    ['transaction', 'lock', 'authorize']
  );
  const blocked = fakeService({ status: 'BLOCKED' });
  await assert.rejects(blocked.service.runExactMatch(actor, BANK_IMPORT, 'c'), (e) => {
    return e instanceof CanonicalApiException && e.code === 'IMPORT_NOT_STAGED' && !e.retryable;
  });
  assert.ok(!blocked.calls.some((c) => c.op === 'create' || c.op === 'audit'));
});

test('AC-BNK-01-01 a run stores exact-reference links and a masked audit row', async () => {
  const lines = [
    { id: 'l1', row_number: 1, transaction_id: 'FT1', transfer_reference: 'GHN-BATCH-7' },
    { id: 'l2', row_number: 2, transaction_id: 'FT2', transfer_reference: 'UNKNOWN-REF' },
  ];
  const { service, calls } = fakeService({
    status: 'STAGED',
    lines,
    hits: [hit(ACC_A, 'GHN-BATCH-7')],
  });
  const run = await service.runExactMatch(actor, BANK_IMPORT, 'not-a-uuid');
  assert.equal(run.matched_count, 1);
  assert.equal(run.no_match_count, 1);
  assert.equal(run.outcomes_truncated, false);
  assert.deepEqual(run.outcomes[0].batch, {
    carrier_account_id: ACC_A,
    carrier_statement_import_id: IMP_A,
    batch_ref: 'GHN-BATCH-7',
  });
  const created = calls.find((c) => c.op === 'create')!.args as { data: unknown[] };
  assert.deepEqual(created.data, [
    {
      merchant_id: MERCHANT,
      bank_line_id: 'l1',
      transaction_id: 'FT1',
      carrier_account_id: ACC_A,
      carrier_statement_import_id: IMP_A,
      batch_ref: 'GHN-BATCH-7',
      match_kind: 'EXACT_REFERENCE',
      matched_by: USER,
    },
  ]);
  // D8: the run is one READ COMMITTED transaction, whatever the database default is.
  assert.deepEqual(calls.find((c) => c.op === 'transaction')!.args, {
    isolationLevel: 'ReadCommitted',
    maxWait: 10_000,
    timeout: 60_000,
  });
  const audit = JSON.stringify(calls.find((c) => c.op === 'audit')!.args);
  for (const secret of ['FT1', 'GHN-BATCH-7', 'UNKNOWN-REF', 'not-a-uuid']) {
    assert.ok(!audit.includes(secret), `audit must not carry ${secret}`);
  }
});

test('AC-BNK-01-06 an undecodable import id is rewritten and any request body is refused', () => {
  assert.equal(
    rewriteExactMatchPath('/api/v1/bank-statements/imports/%FF/exact-matches'),
    '/api/v1/bank-statements/imports/invalid/exact-matches'
  );
  const ok = `/api/v1/bank-statements/imports/${BANK_IMPORT}/exact-matches`;
  assert.equal(rewriteExactMatchPath(ok), ok);
  assert.equal(hasBody({ 'content-length': '00' }), false);
  assert.equal(hasBody({}), false);
  assert.equal(hasBody({ 'content-length': '2' }), true);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);

  let handler: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerExactMatchRouteGuard({ use: (fn: typeof handler) => (handler = fn) });
  const req = Object.assign(new EventEmitter(), {
    method: 'POST',
    url: `${ok}?x=1`,
    headers: { 'content-length': '2' },
    resume: () => undefined,
  });
  const sent: { status?: number; body?: string } = {};
  const res = {
    writeHead: (s: number) => (sent.status = s),
    end: (b: string) => (sent.body = b),
  };
  let passed = false;
  handler(req, res, () => (passed = true));
  assert.equal(passed, false);
  assert.equal(sent.status, 400);
  const body = JSON.parse(sent.body!);
  assert.equal(body.error.fields[0].code, 'NOT_ALLOWED');
  assert.equal(typeof body.meta.correlation_id, 'string');
  const empty = Object.assign(new EventEmitter(), { method: 'POST', url: ok, headers: {} });
  handler(empty, res, () => (passed = true));
  assert.equal(passed, true);
});

test('FEAT-ADM-06 a shop without COD_BANK_RECONCILIATION cannot run matching; nothing is written', async () => {
  capabilities.disable('COD_BANK_RECONCILIATION');
  try {
    const f = fakeService({ status: 'STAGED' });
    await assert.rejects(f.service.runExactMatch({ ...actor }, BANK_IMPORT, 'c'), (e) => {
      return (
        e instanceof CanonicalApiException &&
        e.getStatus() === 403 &&
        e.code === 'CAPABILITY_DISABLED'
      );
    });
    assert.deepEqual(
      f.calls.map((c) => c.op),
      ['transaction', 'lock', 'authorize']
    );
  } finally {
    capabilities.reset();
  }
});
