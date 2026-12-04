import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { AllocationActor } from '../bank-allocations/allocation-scope';
import type { PrismaService } from '../prisma/prisma.service';
import { PERMISSIONS_KEY } from '../rbac/rbac.guard';
import { matchListQuery } from './match-list-input';
import { MATCH_LIST_LIMIT, MatchListService } from './match-list.service';
import { ReferenceMatchesController } from './reference-matches.controller';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CSI = '44444444-4444-4444-8444-444444444444';
const actor = { merchantId: SHOP, userId: USER, sessionId: 's' } as AllocationActor;

const link = (n: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  bank_line_id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  transaction_id: `FT${n}`,
  carrier_account_id: ACC,
  carrier_statement_import_id: CSI,
  batch_ref: 'GHN-B-7',
  match_kind: 'EXACT_REFERENCE',
  matched_by: USER,
  created_at: new Date(n * 1000),
  bank_line: { import_id: IMPORT, row_number: n },
});

function fakeDb(opts: { found?: boolean; account?: boolean; rows?: unknown[] } = {}) {
  const calls = { lists: [] as any[], tx: [] as unknown[] };
  const tx = {
    bankStatementImport: {
      findFirst: async ({ where }: any) =>
        opts.found === false || where.merchant_id !== SHOP ? null : { id: where.id },
    },
    user: {
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: [ACC],
      }),
    },
    carrierAccount: { findFirst: async () => (opts.account === false ? null : { id: ACC }) },
    bankReferenceMatch: {
      findMany: async (args: unknown) => {
        calls.lists.push(args);
        return opts.rows ?? [link(1), link(2)];
      },
    },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown, options: unknown) => {
      calls.tx.push(options);
      return fn(tx);
    },
  };
  return { service: new MatchListService(db as unknown as PrismaService), calls };
}

/** The response body of a refusal: status, envelope and field list, compared byte for byte. */
async function refusal(p: Promise<unknown>) {
  const err = await p.then(
    () => assert.fail('expected a refusal'),
    (e: unknown) => e as CanonicalApiException
  );
  assert.ok(err instanceof CanonicalApiException);
  return JSON.stringify({ status: err.getStatus(), body: err.getResponse(), fields: err.fields });
}

function fields(query: Record<string, unknown>) {
  try {
    matchListQuery(query);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.doesNotMatch(JSON.stringify(err), /SECRET/);
    return err.fields?.map((f) => `${f.field}:${f.code}`);
  }
  return 'ok';
}

test('AC-BNK-01-07 list by import: in-scope links in row order, has_more, identical 404, strict query', async () => {
  // D12: exactly one selector, each key once, closed keys; errors name the field, not the value.
  assert.deepEqual(matchListQuery({ import_id: IMPORT }), { side: 'import', import_id: IMPORT });
  assert.deepEqual(fields({}), ['query:REQUIRED']);
  assert.deepEqual(fields({ import_id: IMPORT, batch_ref: 'B-1' }), ['query:ONE_SELECTOR']);
  assert.deepEqual(fields({ import_id: [IMPORT, 'SECRET'] }), ['import_id:INVALID_FORMAT']);
  assert.deepEqual(fields({ import_id: IMPORT, SECRET: '1' }), ['query:UNKNOWN_FIELD']);

  const db = fakeDb();
  const list = await db.service.list(actor, { side: 'import', import_id: IMPORT.toUpperCase() });
  assert.deepEqual(db.calls.tx, [{ isolationLevel: 'RepeatableRead' }]);
  const [args] = db.calls.lists;
  assert.equal(args.where.merchant_id, SHOP);
  assert.deepEqual(args.where.bank_line, { import_id: IMPORT });
  assert.ok(args.where.carrier_account, 'filtered to the caller account scope');
  assert.deepEqual(args.orderBy, [{ bank_line: { row_number: 'asc' } }, { id: 'asc' }]);
  assert.equal(args.take, MATCH_LIST_LIMIT + 1);
  assert.equal(list.has_more, false);
  assert.deepEqual(
    list.items.map((i) => [i.row_number, i.transaction_id, i.import_id, i.match_kind]),
    [
      [1, 'FT1', IMPORT, 'EXACT_REFERENCE'],
      [2, 'FT2', IMPORT, 'EXACT_REFERENCE'],
    ]
  );
  assert.equal(list.items[0].created_at, new Date(1000).toISOString());
  assert.ok(!('amount_vnd' in list.items[0]), 'a link carries no amount');

  const full = fakeDb({
    rows: Array.from({ length: MATCH_LIST_LIMIT + 1 }, (_, i) => link(i + 1)),
  });
  const page = await full.service.list(actor, { side: 'import', import_id: IMPORT });
  assert.equal(page.items.length, MATCH_LIST_LIMIT);
  assert.equal(page.has_more, true);

  // Unknown, malformed and another shop's import are one identical 404 naming import_id.
  const unknown = await refusal(
    fakeDb({ found: false }).service.list(actor, { side: 'import', import_id: IMPORT })
  );
  assert.match(unknown, /"import_id"/);
  const malformed = fakeDb();
  assert.equal(
    await refusal(malformed.service.list(actor, { side: 'import', import_id: 'nope' })),
    unknown
  );
  assert.deepEqual(malformed.calls.lists, []);
  const foreign = { ...actor, merchantId: '99999999-9999-4999-8999-999999999999' };
  assert.equal(
    await refusal(fakeDb().service.list(foreign, { side: 'import', import_id: IMPORT })),
    unknown
  );

  // The read grant only; a shopless session is 403 before the query is parsed.
  const required = Reflect.getMetadata(PERMISSIONS_KEY, ReferenceMatchesController.prototype.list);
  assert.deepEqual(required, ['reconciliation:allocate_bank_receipt']);
  const controller = new ReferenceMatchesController(
    { list: () => assert.fail('never listed') } as never,
    {} as never
  );
  const shopless = { actorContext: { userId: USER }, query: { SECRET: '1' } };
  await assert.rejects(
    controller.list(shopless as never, {} as never),
    (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 403
  );
});

test('AC-BNK-01-08 list by batch: that account and reference oldest first; out-of-scope is one 404', async () => {
  assert.deepEqual(
    matchListQuery({ carrier_account_id: ACC.toUpperCase(), batch_ref: 'GHN-B-7' }),
    {
      side: 'batch',
      carrier_account_id: ACC,
      batch_ref: 'GHN-B-7',
    }
  );
  assert.deepEqual(fields({ carrier_account_id: ACC }), ['batch_ref:REQUIRED']);
  assert.deepEqual(fields({ batch_ref: 'GHN-B-7' }), ['carrier_account_id:REQUIRED']);
  assert.deepEqual(fields({ carrier_account_id: 'SECRET', batch_ref: 'B' }), [
    'carrier_account_id:INVALID_FORMAT',
  ]);
  assert.deepEqual(fields({ carrier_account_id: ACC, batch_ref: ' SECRET' }), [
    'batch_ref:INVALID_FORMAT',
  ]);

  const query = { side: 'batch', carrier_account_id: ACC, batch_ref: 'GHN-B-7' } as const;
  const db = fakeDb();
  const list = await db.service.list(actor, query);
  const [args] = db.calls.lists;
  assert.deepEqual(args.where, {
    merchant_id: SHOP,
    carrier_account_id: ACC,
    batch_ref: 'GHN-B-7',
  });
  assert.deepEqual(args.orderBy, [{ created_at: 'asc' }, { id: 'asc' }]);
  assert.deepEqual(
    list.items.map((i) => i.transaction_id),
    ['FT1', 'FT2']
  );

  // Unknown, another shop's and an out-of-scope account all read "no such account".
  const outside = fakeDb({ account: false });
  const body = await refusal(outside.service.list(actor, query));
  assert.match(body, /"carrier_account_id"/);
  assert.match(body, /404/);
  assert.deepEqual(outside.calls.lists, [], 'no link is read for an account outside the scope');
});
