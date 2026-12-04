import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { allocationListQuery, type AllocationListQuery } from './allocation-list-input';
import { AllocationListService, LIST_LIMIT } from './allocation-list.service';
import { BankAllocationsController } from './bank-allocations.controller';
import { BankAllocationsService } from './bank-allocations.service';
import { PERMISSIONS_KEY } from '../rbac/rbac.guard';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CSI = '44444444-4444-4444-8444-444444444444';
const actor = { merchantId: SHOP, userId: USER, sessionId: 's' };

const row = (i: number, amount: bigint) => ({
  id: `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`,
  merchant_id: SHOP,
  bank_line_id: LINE,
  carrier_account_id: ACC,
  batch_ref: 'GHN-B-7',
  carrier_statement_import_id: CSI,
  amount_vnd: amount,
  allocated_by: USER,
  created_at: new Date(i * 1000),
});

function fakeDb(opts: {
  line?: object | null;
  account?: boolean;
  user?: object;
  batch?: object | null;
  sum?: bigint | null;
  rows?: ReturnType<typeof row>[];
}) {
  const calls: { findMany: Array<Record<string, any>>; sql: string[]; isolation?: string } = {
    findMany: [],
    sql: [],
  };
  const tx = {
    user: {
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: [],
        warehouse_scopes: ['*'],
        carrier_account_scopes: [ACC],
        ...opts.user,
      }),
    },
    carrierAccount: { findFirst: async () => (opts.account === false ? null : { id: ACC }) },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      calls.sql.push(text);
      if (text.includes('FROM bank_statement_import_lines')) {
        if (opts.line === null) return [];
        const line = { transaction_id: 'FT001', amount_vnd: 1_000_000n, direction: 'CREDIT' };
        return [{ ...line, status: 'VALID', is_duplicate: false, ...opts.line }];
      }
      if (text.includes('carrier_statement_imports')) {
        return opts.batch === null
          ? []
          : [{ carrier_statement_import_id: CSI, net_vnd: 700_000n, ...opts.batch }];
      }
      throw new Error(`unexpected SQL ${text}`);
    },
    bankAllocation: {
      aggregate: async () => ({ _sum: { amount_vnd: opts.sum === undefined ? 0n : opts.sum } }),
      findMany: async (args: Record<string, any>) => {
        calls.findMany.push(args);
        return (opts.rows ?? []).slice(0, args.take);
      },
    },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown, o: { isolationLevel: string }) => {
      calls.isolation = o.isolationLevel;
      return fn(tx);
    },
  };
  const prisma = db as unknown as PrismaService;
  const allocations = new BankAllocationsService(prisma, {} as RbacService);
  return { service: new AllocationListService(prisma, allocations), calls };
}

const byLine: AllocationListQuery = { side: 'line', bank_line_id: LINE };
const byBatch: AllocationListQuery = {
  side: 'batch',
  carrier_account_id: ACC,
  batch_ref: 'GHN-B-7',
};

async function rejectsWith(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

test('AC-BNK-03-07 a line and a batch list their live links with totals and the over-allocated flag', async () => {
  const lineDb = fakeDb({ sum: 900_000n, rows: [row(1, 600_000n), row(2, 300_000n)] });
  const line = await lineDb.service.list(actor, byLine);
  assert.equal(lineDb.calls.isolation, 'RepeatableRead');
  assert.deepEqual(line.line, {
    bank_line_id: LINE,
    transaction_id: 'FT001',
    amount_vnd: 1_000_000,
    allocated_vnd: 900_000,
    remaining_vnd: 100_000,
  });
  assert.equal(line.batch, null);
  assert.deepEqual(
    line.items.map((i) => i.amount_vnd),
    [600_000, 300_000]
  );
  assert.equal(line.has_more, false);
  // Items are filtered to the caller's granted accounts and are oldest first.
  const [args] = lineDb.calls.findMany;
  assert.deepEqual(args.where, {
    merchant_id: SHOP,
    bank_line_id: LINE,
    carrier_account: { id: { in: [ACC] }, warehouse_id: { not: null } },
  });
  assert.deepEqual(args.orderBy, [{ created_at: 'asc' }, { id: 'asc' }]);

  const fits = await fakeDb({ sum: 500_000n, rows: [row(1, 500_000n)] }).service.list(
    actor,
    byBatch
  );
  assert.deepEqual(fits.batch, {
    carrier_account_id: ACC,
    batch_ref: 'GHN-B-7',
    carrier_statement_import_id: CSI,
    net_vnd: 700_000,
    allocated_vnd: 500_000,
    remaining_vnd: 200_000,
    over_allocated: false,
  });
  // D10: a later revision lowered the net to 400 000 below the 500 000 already allocated.
  const lowered = await fakeDb({ sum: 500_000n, batch: { net_vnd: 400_000n } }).service.list(
    actor,
    byBatch
  );
  assert.equal(lowered.batch?.remaining_vnd, -100_000);
  assert.equal(lowered.batch?.over_allocated, true);

  const many = Array.from({ length: LIST_LIMIT + 1 }, (_, i) => row(i, 1n));
  const capped = await fakeDb({ rows: many, sum: 201n }).service.list(actor, byBatch);
  assert.equal(capped.items.length, LIST_LIMIT);
  assert.equal(capped.has_more, true);
});

test('AC-BNK-03-08 list refusals: one selector, tenant line, identical batch 404, eligibility, grant', async () => {
  const codes = (q: Record<string, unknown>) => {
    try {
      allocationListQuery(q);
    } catch (err) {
      assert.doesNotMatch(JSON.stringify(err), /not-a-uuid|x y/);
      return (err as CanonicalApiException).fields?.map((f) => `${f.field}:${f.code}`);
    }
    return 'ok';
  };
  assert.deepEqual(allocationListQuery({ bank_line_id: LINE.toUpperCase() }), byLine);
  assert.deepEqual(allocationListQuery({ carrier_account_id: ACC, batch_ref: 'GHN-B-7' }), byBatch);
  assert.deepEqual(codes({}), ['query:REQUIRED']);
  assert.deepEqual(codes({ bank_line_id: LINE, carrier_account_id: ACC }), ['query:ONE_SELECTOR']);
  assert.deepEqual(codes({ bank_line_id: LINE, page: '1' }), ['query:UNKNOWN_FIELD']);
  assert.deepEqual(codes({ bank_line_id: [LINE, LINE] }), ['bank_line_id:INVALID_FORMAT']);
  assert.deepEqual(codes({ bank_line_id: 'not-a-uuid' }), ['bank_line_id:INVALID_FORMAT']);
  assert.deepEqual(codes({ carrier_account_id: ACC }), ['batch_ref:REQUIRED']);
  assert.deepEqual(codes({ carrier_account_id: ACC, batch_ref: 'x y' }), [
    'batch_ref:INVALID_FORMAT',
  ]);

  // Another shop's or an unknown line is not found; the line query is bound to the session shop.
  const foreign = fakeDb({ line: null });
  await rejectsWith(foreign.service.list(actor, byLine), 404, 'RESOURCE_NOT_FOUND');
  assert.match(foreign.calls.sql[0], /merchant_id = \?::uuid/);
  await rejectsWith(
    fakeDb({ line: { direction: 'DEBIT' } }).service.list(actor, byLine),
    409,
    'LINE_NOT_ELIGIBLE'
  );
  // D4: an out-of-scope account and an unknown reference give the very same 404 body.
  const body404 = async (db: ReturnType<typeof fakeDb>) => {
    const err = await db.service.list(actor, byBatch).then(
      () => assert.fail('expected 404'),
      (e: unknown) => e as CanonicalApiException
    );
    return JSON.stringify({ status: err.getStatus(), body: err.getResponse(), fields: err.fields });
  };
  const unknownRef = await body404(fakeDb({ batch: null }));
  const outside = fakeDb({ account: false });
  assert.equal(await body404(outside), unknownRef);
  assert.equal(outside.calls.sql.length, 0, 'an out-of-scope batch is never read');
  assert.equal(await body404(fakeDb({ user: { role: 'PLATFORM_ADMIN' } })), unknownRef);
  // A platform admin listing a line sees its totals but no link.
  const admin = await fakeDb({ user: { role: 'PLATFORM_ADMIN' }, rows: [row(1, 1n)] }).service.list(
    actor,
    byLine
  );
  assert.deepEqual(admin.items, []);

  // A shopless session is refused before the query is read; the route needs the allocate grant.
  const controller = new BankAllocationsController({} as never, {} as never, {} as never);
  await rejectsWith(
    controller.list({ actorContext: { userId: USER }, query: { x: 1 } } as never, {} as never),
    403,
    'FORBIDDEN'
  );
  const required = Reflect.getMetadata(PERMISSIONS_KEY, BankAllocationsController.prototype.list);
  assert.deepEqual(required, ['reconciliation:allocate_bank_receipt']);
});
