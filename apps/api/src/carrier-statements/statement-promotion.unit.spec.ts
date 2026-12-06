import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { StatementActor } from './carrier-statements.service';
import type { HeldBatch, PromotableLine } from './statement-promotion-plan';
import { StatementPromotionService } from './statement-promotion.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const PERIOD = '55555555-5555-4555-8555-555555555555';
const OLD_IMPORT = '66666666-6666-4666-8666-666666666666';
const RAW = '77777777-7777-4777-8777-777777777777';
const HELD = '88888888-8888-4888-8888-888888888888';
const BATCH = (n: number) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`;
const actor = { merchantId: SHOP, userId: USER } as StatementActor;

test('a new promotion starts the missing-statement sweep after commit for its own account', async () => {
  const state = baseState();
  const sweeps: { committed: boolean; values: unknown[] }[] = [];
  let committed = false;
  const db = {
    async $transaction<T>(work: (tx: ReturnType<typeof fakeTx>) => Promise<T>) {
      committed = false;
      const result = await work(fakeTx(state));
      committed = true;
      return result;
    },
    async $queryRaw({ values }: { values: unknown[] }) {
      sweeps.push({ committed, values });
      return [];
    },
  };
  const promotions = new StatementPromotionService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  const result = await promotions.promote(actor, IMPORT, PERIOD, '');
  assert.equal(result.created, true);
  assert.deepEqual(sweeps, [{ committed: true, values: [SHOP, ACCOUNT, 200] }]);

  state.done = { id: IMPORT, period_id: PERIOD };
  state.storedText = JSON.stringify(result.data);
  assert.equal((await promotions.promote(actor, IMPORT, PERIOD, '')).created, false);
  assert.equal(sweeps.length, 1);
});

const line = (row: number, batch: string, cod: bigint, fee: bigint, status = 'VALID') =>
  ({
    row_number: row,
    status,
    waybill: `GH${row}`,
    batch_ref: batch,
    cod_vnd: cod,
    fee_total_vnd: fee,
  }) as PromotableLine;

type State = ReturnType<typeof baseState>;
function baseState() {
  return {
    user: {
      role: 'OWNER',
      custom_role_id: null as string | null,
      store_scopes: [] as string[],
      warehouse_scopes: [] as string[],
      carrier_account_scopes: [] as string[],
    },
    statement: {
      id: IMPORT,
      carrier_account_id: ACCOUNT,
      revision: 2,
      status: 'STAGED',
      file_sha256: 'a'.repeat(64),
    } as Record<string, unknown> | null,
    done: null as { id: string; period_id: string } | null,
    storedText: '',
    period: { carrier_account_id: ACCOUNT, status: 'OPEN' } as {
      carrier_account_id: string;
      status: string;
    } | null,
    lines: [
      line(1, 'B1', 500_000n, 30_000n),
      line(2, 'B2', 0n, 20_000n),
      line(3, 'B1', 100_000n, 10_000n, 'WARNING'),
      line(4, 'B2', 200_000n, 0n),
    ],
    held: [] as HeldBatch[],
    raw: { id: RAW } as { id: string } | null,
    sql: [] as { text: string; values: unknown[] }[],
    where: {} as Record<string, unknown>,
    writes: [] as { op: string; args: any }[],
  };
}

function fakeTx(s: State) {
  let n = 0;
  const write = (op: string) => async (args: any) => {
    s.writes.push({ op, args });
    return op === 'settlementBatch.create' ? { id: BATCH(++n) } : {};
  };
  return {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('$');
      s.sql.push({ text, values });
      if (text.includes('FROM audit_periods')) return s.period ? [s.period] : [];
      if (text.includes('FROM settlement_batches')) return s.held;
      if (text.includes('FROM carrier_statement_promotions')) return [{ result: s.storedText }];
      return [];
    },
    user: { findFirst: async (a: any) => ((s.where.user = a.where), s.user) },
    carrierStatementImport: {
      findFirst: async (a: any) => ((s.where.import = a.where), s.statement),
    },
    carrierStatementPromotion: { findFirst: async () => s.done, create: write('promotion.create') },
    carrierStatementImportLine: {
      findMany: async (a: any) => ((s.where.lines = a.where), s.lines),
    },
    settlementBatch: {
      create: write('settlementBatch.create'),
      update: write('settlementBatch.update'),
    },
    settlementLine: {
      deleteMany: write('settlementLine.deleteMany'),
      createMany: write('settlementLine.createMany'),
    },
    rawSourceFile: { findFirst: async (a: any) => ((s.where.raw = a.where), s.raw) },
    auditLog: { create: write('auditLog.create') },
  };
}

const rbac = { lockAndAuthorizeActor: async () => ({ permSet: new Set<string>() }) };
const service = (r: object = rbac) =>
  new StatementPromotionService({} as PrismaService, r as unknown as RbacService);
const run = (s: State, id = IMPORT, period = PERIOD, r?: object) =>
  service(r).run(fakeTx(s) as never, actor, id, period, 'corr');
const ops = (s: State) => s.writes.map((w) => w.op);

async function rejects(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    const r = e.getResponse() as { error: { code: string } };
    assert.equal(e.getStatus(), status);
    assert.equal(r.error.code, code);
    return true;
  });
}

test('AC-IMP-04-13 a STAGED import becomes one batch per reference and one line per row', async () => {
  const s = baseState();
  const result = await run(s);
  assert.equal(result.created, true);
  const created = s.writes.filter((w) => w.op === 'settlementBatch.create').map((w) => w.args.data);
  assert.deepEqual(
    created.map((d) => [
      d.external_batch_ref,
      d.carrier_reported_amount_vnd,
      d.period_id,
      d.source_import_id,
      d.merchant_id,
    ]),
    [
      ['B1', 560_000n, PERIOD, IMPORT, SHOP],
      ['B2', 180_000n, PERIOD, IMPORT, SHOP],
    ]
  );
  const lines = s.writes
    .filter((w) => w.op === 'settlementLine.createMany')
    .flatMap((w) => w.args.data);
  assert.deepEqual(
    lines.map((l) => [l.row_number, l.import_id, l.merchant_id, l.settlement_batch_id]),
    [
      [1, IMPORT, SHOP, BATCH(1)],
      [3, IMPORT, SHOP, BATCH(1)],
      [2, IMPORT, SHOP, BATCH(2)],
      [4, IMPORT, SHOP, BATCH(2)],
    ]
  );
  assert.deepEqual(
    result.data.batches.map((b) => [
      b.external_batch_ref,
      b.line_count,
      b.carrier_reported_amount_vnd,
      b.outcome,
    ]),
    [
      ['B1', 2, 560_000, 'CREATED'],
      ['B2', 2, 180_000, 'CREATED'],
    ]
  );
  assert.equal(result.data.promoted_by, USER);
  assert.equal(result.data.raw_source_file_id, RAW);
  assert.deepEqual(s.where.raw, {
    merchant_id: SHOP,
    source_type: 'CARRIER_STATEMENT',
    sha256: 'a'.repeat(64),
  });
  const promotion = s.writes.find((w) => w.op === 'promotion.create')!.args.data;
  assert.equal(promotion.promoted_by, USER);
  assert.deepEqual(promotion.result, result.data);
  const audit = s.writes.find((w) => w.op === 'auditLog.create')!.args.data;
  assert.equal(audit.action, 'carrier_statement_import.promoted');
  assert.doesNotMatch(JSON.stringify(audit), /B1|GH1|560000/);
});

test('AC-IMP-04-13 no raw source file of the same checksum links null', async () => {
  const s = baseState();
  s.raw = null;
  assert.equal((await run(s)).data.raw_source_file_id, null);
});

test('AC-IMP-04-14 a replay returns the stored result and writes nothing; another period is 409', async () => {
  const first = await run(baseState());
  const s = baseState();
  s.done = { id: BATCH(9), period_id: PERIOD };
  s.storedText = JSON.stringify(first.data);
  const replay = await run(s);
  assert.equal(replay.created, false);
  assert.deepEqual(replay.data, first.data);
  assert.deepEqual(ops(s), []);
  await rejects(run(s, IMPORT, BATCH(7)), 409, 'ALREADY_PROMOTED');
  s.storedText = JSON.stringify({ ...first.data, revision: 1.5 });
  await rejects(run(s), 500, 'INTERNAL_ERROR');
});

const held = (x: Partial<HeldBatch> = {}): HeldBatch => ({
  id: HELD,
  external_batch_ref: 'B1',
  period_id: PERIOD,
  source_import_id: OLD_IMPORT,
  source_revision: 1,
  bank_received_amount_vnd: 560_000n,
  ...x,
});

test('AC-IMP-04-15 a newer revision supersedes: lines replaced, amount and bank status updated', async () => {
  const s = baseState();
  s.held = [held()];
  const result = await run(s);
  const del = s.writes.find((w) => w.op === 'settlementLine.deleteMany')!.args;
  assert.deepEqual(del.where, { merchant_id: SHOP, settlement_batch_id: HELD });
  const upd = s.writes.find((w) => w.op === 'settlementBatch.update')!.args;
  assert.deepEqual(upd.where, { id: HELD, merchant_id: SHOP });
  assert.equal(upd.data.carrier_reported_amount_vnd, 560_000n);
  assert.equal(upd.data.bank_status, 'MATCHED_FULL');
  assert.equal(upd.data.source_import_id, IMPORT);
  assert.deepEqual(result.data.batches[0], {
    settlement_batch_id: HELD,
    external_batch_ref: 'B1',
    line_count: 2,
    carrier_reported_amount_vnd: 560_000,
    outcome: 'SUPERSEDED',
    superseded_import_id: OLD_IMPORT,
  });
  const lock = s.sql.find((q) => q.text.includes('FROM settlement_batches'))!;
  assert.match(lock.text, /FOR UPDATE/);
  assert.deepEqual(lock.values.slice(0, 2), [SHOP, ACCOUNT]);
  const short = baseState();
  short.held = [held({ bank_received_amount_vnd: 100n })];
  await run(short);
  assert.equal(
    short.writes.find((w) => w.op === 'settlementBatch.update')!.args.data.bank_status,
    'RECEIVED_SHORT'
  );
});

test('AC-IMP-04-15 an older revision, a hand-made batch, another period: 409 and nothing written', async () => {
  for (const [h, code] of [
    [held({ source_revision: 3 }), 'REVISION_SUPERSEDED'],
    [held({ source_import_id: null, source_revision: null }), 'BATCH_EXISTS'],
    [held({ period_id: BATCH(5) }), 'BATCH_IN_OTHER_PERIOD'],
  ] as const) {
    const s = baseState();
    s.held = [held({ external_batch_ref: 'B2', source_revision: 1 }), h];
    await rejects(run(s), 409, code);
    assert.deepEqual(ops(s), []);
  }
});

test('AC-IMP-04-16 BLOCKED import, closed period and negative net are 409 with nothing written', async () => {
  const blocked = baseState();
  blocked.statement!.status = 'BLOCKED';
  await rejects(run(blocked), 409, 'IMPORT_NOT_STAGED');
  const closed = baseState();
  closed.period = { carrier_account_id: ACCOUNT, status: 'CLOSED' };
  await rejects(run(closed), 409, 'PERIOD_CLOSED');
  const negative = baseState();
  negative.lines = [line(1, 'B1', 10_000n, 30_000n), line(2, 'B2', 50_000n, 0n)];
  await rejects(run(negative), 409, 'BATCH_NET_NEGATIVE');
  const corrupt = baseState();
  corrupt.lines = [line(1, 'B1', 10_000n, 0n, 'ERROR')];
  await rejects(run(corrupt), 500, 'INTERNAL_ERROR');
  for (const s of [blocked, closed, negative, corrupt]) assert.deepEqual(ops(s), []);
});

test('AC-IMP-04-17 the import is read inside the shop and the carrier account/warehouse grants', async () => {
  const s = baseState();
  s.user = {
    role: 'ACCOUNTANT',
    custom_role_id: null,
    store_scopes: [],
    warehouse_scopes: ['WH-A'],
    carrier_account_scopes: [ACCOUNT],
  };
  await run(s, IMPORT.toUpperCase());
  assert.deepEqual(s.where.user, { id: USER, merchant_id: SHOP });
  const where = s.where.import as Record<string, any>;
  assert.equal(where.id, IMPORT);
  assert.equal(where.merchant_id, SHOP);
  assert.deepEqual(where.carrier_account.is.id, { in: [ACCOUNT] });
  assert.ok(where.carrier_account.is.warehouse, 'warehouse grant applied');
  assert.deepEqual(s.where.lines, { import_id: IMPORT, merchant_id: SHOP });
  const period = s.sql.find((q) => q.text.includes('FROM audit_periods'))!;
  assert.match(period.text, /merchant_id = \$::uuid\s+FOR SHARE/);
  assert.deepEqual(period.values, [PERIOD, SHOP]);
});

test('AC-IMP-04-17 unknown, malformed, foreign or out-of-grant import is 404; foreign period 400', async () => {
  const s = baseState();
  s.statement = null;
  await rejects(run(s), 404, 'RESOURCE_NOT_FOUND');
  await rejects(run(baseState(), 'invalid'), 404, 'RESOURCE_NOT_FOUND');
  const admin = baseState();
  admin.user.role = 'PLATFORM_ADMIN';
  await rejects(run(admin), 404, 'RESOURCE_NOT_FOUND');
  const foreign = baseState();
  foreign.period = null;
  await rejects(run(foreign), 400, 'VALIDATION_ERROR');
  const other = baseState();
  other.period = { carrier_account_id: BATCH(3), status: 'OPEN' };
  await rejects(run(other), 400, 'VALIDATION_ERROR');
  const denied = baseState();
  const no = {
    lockAndAuthorizeActor: async () => {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'x');
    },
  };
  await rejects(run(denied, IMPORT, PERIOD, no), 403, 'FORBIDDEN');
  for (const x of [s, admin, foreign, other, denied]) assert.deepEqual(ops(x), []);
});

test('FEAT-BAT-03 D11 promotion locks every reference it attaches, sorted, before the period row', async () => {
  const s = baseState();
  s.lines = [
    line(1, 'B2', 500_000n, 30_000n),
    line(2, 'B1', 100_000n, 20_000n),
    line(3, 'B2', 200_000n, 0n),
  ];
  assert.equal((await run(s)).created, true);
  const locks = s.sql.filter((q) => q.text.includes('pg_advisory_xact_lock'));
  // The same keys the allocation and reversal guard takes for (shop, account, reference).
  assert.deepEqual(
    locks.map((q) => q.values),
    [[`bnk03:${SHOP}:${ACCOUNT}:B1`], [`bnk03:${SHOP}:${ACCOUNT}:B2`]]
  );
  const at = (needle: string) => s.sql.findIndex((q) => q.text.includes(needle));
  assert.ok(at('FROM merchants') < at('pg_advisory_xact_lock'));
  assert.ok(s.sql.lastIndexOf(locks[1]) < at('FROM audit_periods'));
  const created = s.writes.findIndex((w) => w.op === 'settlementBatch.create');
  assert.ok(created >= 0);
});
