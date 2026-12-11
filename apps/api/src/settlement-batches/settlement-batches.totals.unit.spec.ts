import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { PeriodActor } from '../settlement-periods/settlement-periods.service';
import { BatchAmountRangeError, batchInput } from './batch-input';
import { type BatchAggregate, periodTotals } from './batch-totals';
import { BATCH_READ_PERMISSION, SettlementBatchesService } from './settlement-batches.service';

const SHOP = '33333333-3333-4333-8333-333333333333';
const PERIOD = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const OTHER_ACCOUNT = '55555555-5555-4555-8555-555555555555';
const valid = { external_batch_ref: 'GHN-2026-11/07', carrier_reported_amount_vnd: 1_250_000 };

function aggregate(over: Partial<BatchAggregate['_sum']> = {}): BatchAggregate {
  return {
    _count: { _all: 3, carrier_reported_waybill_count: 2 },
    _sum: {
      carrier_reported_amount_vnd: 3_500_000n,
      carrier_reported_waybill_count: 57,
      ...over,
    },
  };
}

test('AC-BAT-01-07 the waybill count is optional, exact and bounded, named without its value', () => {
  assert.equal(batchInput(valid).carrier_reported_waybill_count, null);
  assert.equal(
    batchInput({ ...valid, carrier_reported_waybill_count: 0 }).carrier_reported_waybill_count,
    0
  );
  assert.equal(
    batchInput({ ...valid, carrier_reported_waybill_count: 1_000_000 })
      .carrier_reported_waybill_count,
    1_000_000
  );
  for (const bad of [-1, 2.5, '12', null, 1_000_001, Number.MAX_SAFE_INTEGER + 1]) {
    try {
      batchInput({ ...valid, carrier_reported_waybill_count: bad });
      assert.fail(`accepted ${String(bad)}`);
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 400);
      assert.equal(err.fields?.[0]?.field, 'carrier_reported_waybill_count');
      assert.doesNotMatch(JSON.stringify(err.getResponse()), /1000001|2\.5/);
    }
  }
});

test('AC-BAT-01-08 period totals count missing data separately and an empty period is zero', () => {
  assert.deepEqual(periodTotals(aggregate(), { amount: 1_000_000n, batches: 1n }), {
    batch_count: 3,
    carrier_reported_amount_vnd: 3_500_000,
    carrier_reported_waybill_count: 57,
    batches_without_waybill_count: 1,
    bank_received_amount_vnd: 1_000_000,
    batches_without_bank_data: 2,
  });
  const empty: BatchAggregate = {
    _count: { _all: 0, carrier_reported_waybill_count: 0 },
    _sum: {
      carrier_reported_amount_vnd: null,
      carrier_reported_waybill_count: null,
    },
  };
  assert.deepEqual(periodTotals(empty, { amount: 0n, batches: 0n }), {
    batch_count: 0,
    carrier_reported_amount_vnd: 0,
    carrier_reported_waybill_count: 0,
    batches_without_waybill_count: 0,
    bank_received_amount_vnd: 0,
    batches_without_bank_data: 0,
  });
});

test('AC-BAT-01-09 a period total outside the exact JSON range fails closed as 500', () => {
  const huge = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
  for (const over of [
    { carrier_reported_amount_vnd: huge },
    {},
    { carrier_reported_waybill_count: huge },
  ]) {
    assert.throws(
      () =>
        periodTotals(aggregate(over), {
          amount: Object.keys(over).length ? 0n : huge,
          batches: 1n,
        }),
      (err: unknown) =>
        err instanceof BatchAmountRangeError &&
        err.getStatus() === 500 &&
        err.code === 'INTERNAL_ERROR' &&
        err.retryable === false
    );
  }
});

/** A fake snapshot: the period lookup applies the account filter the service passes it. */
function serviceFor(user: Record<string, unknown>) {
  const seen = { periodWhere: undefined as unknown, aggregateArgs: undefined as unknown };
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findUnique: async () => ({ status: 'active', merchant_id: SHOP }),
      findFirst: async () => user,
    },
    auditPeriod: {
      findFirst: async (args: {
        where: { carrier_account: { is: { id?: { in: string[] } } } };
      }) => {
        seen.periodWhere = args.where;
        const ids = args.where.carrier_account.is.id?.in;
        return ids && !ids.includes(ACCOUNT) ? null : { id: PERIOD };
      },
    },
    $queryRaw: async () => [{ amount: '1000000', batches: 1n }],
    settlementBatch: {
      findMany: async () => [],
      aggregate: async (args: unknown) => {
        seen.aggregateArgs = args;
        return aggregate();
      },
    },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = { getActorPermissions: async () => [BATCH_READ_PERMISSION] };
  const service = new SettlementBatchesService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, seen };
}

const actor = { merchantId: SHOP, userId: 'u1', sessionId: 's1' } as PeriodActor;
const scopes = { store_scopes: ['*'], warehouse_scopes: ['*'] };

test('AC-BAT-01-10 a period outside the actor grants is 404; totals span the whole period', async () => {
  const scoped = serviceFor({
    role: 'ACCOUNTANT',
    custom_role_id: null,
    ...scopes,
    carrier_account_scopes: [OTHER_ACCOUNT],
  });
  await assert.rejects(
    scoped.service.list(actor, PERIOD, { page: 2, page_size: 1 }),
    (err: unknown) => err instanceof CanonicalApiException && err.getStatus() === 404
  );
  assert.deepEqual(scoped.seen.periodWhere, {
    id: PERIOD,
    merchant_id: SHOP,
    carrier_account: { is: { id: { in: [OTHER_ACCOUNT] } } },
  });
  assert.equal(scoped.seen.aggregateArgs, undefined, 'no total is read for an ungranted period');

  const all = serviceFor({
    role: 'ACCOUNTANT',
    custom_role_id: null,
    ...scopes,
    carrier_account_scopes: ['*'],
  });
  const out = await all.service.list(actor, PERIOD, { page: 2, page_size: 1 });
  assert.equal(out.totals.batch_count, 3);
  const args = all.seen.aggregateArgs as Record<string, unknown>;
  assert.deepEqual(args.where, { merchant_id: SHOP, period_id: PERIOD });
  assert.equal(args.skip, undefined, 'totals are not paged');
  assert.equal(args.take, undefined, 'totals are not paged');
});
