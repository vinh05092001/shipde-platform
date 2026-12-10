import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PeriodActor } from '../settlement-periods/settlement-periods.service';
import { SettlementBatchesService } from './settlement-batches.service';

const PERIOD = '11111111-1111-4111-8111-111111111111';
const BATCH = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '33333333-3333-4333-8333-333333333333';
const OTHER_ACCOUNT = '44444444-4444-4444-8444-444444444444';
const actor = { userId: 'u-1', merchantId: 'm-1' } as PeriodActor;

interface Grants {
  carrier_account_scopes: string[];
  warehouse_scopes: string[];
}

/**
 * One period of ACCOUNT (no warehouse) with one batch, behind the service's Prisma calls. Only the
 * carrier-account filter `accountScope` builds is modelled: an explicit account list and the
 * warehouse condition, which an account without a warehouse never meets.
 */
function harness(grants: Grants, periodStatus = 'OPEN') {
  const writes: string[] = [];
  const batch = {
    id: BATCH,
    merchant_id: actor.merchantId,
    period_id: PERIOD,
    carrier_account_id: ACCOUNT,
    external_batch_ref: 'GHN-1',
    carrier_reported_amount_vnd: 1000n,
    carrier_transfer_status: 'NOT_REPORTED',
    carrier_reported_on: null,
    bank_status: 'NO_DATA',
    bank_received_amount_vnd: null,
    bank_observation_version: 0,
    created_by: 'u-0',
    created_at: new Date('2026-11-01T00:00:00Z'),
    updated_at: new Date('2026-11-01T00:00:00Z'),
  };
  const tx = {
    user: {
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        ...grants,
      }),
    },
    auditPeriod: {
      findFirst: async ({ where }: any) => {
        const scope = where.carrier_account?.is;
        assert.ok(scope, 'the period read must carry the grant filter');
        const ids: string[] | undefined = scope.id?.in;
        const inScope = (!ids || ids.includes(ACCOUNT)) && !scope.warehouse && !scope.warehouse_id;
        return where.id === PERIOD && where.merchant_id === actor.merchantId && inScope
          ? { id: PERIOD }
          : null;
      },
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('FROM audit_periods'))
        return [{ carrier_account_id: ACCOUNT, status: periodStatus }];
      if (sql.includes('JOIN bank_allocations')) return [];
      return [{ id: BATCH }];
    },
    settlementBatch: {
      create: async ({ data }: any) => (writes.push('create'), { ...batch, ...data }),
      findFirstOrThrow: async () => ({ ...batch }),
      update: async ({ data }: any) => {
        writes.push('update');
        return {
          ...batch,
          ...data,
          bank_observation_version: data.bank_observation_version ? 1 : 0,
        };
      },
    },
    auditLog: { create: async () => writes.push('audit') },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      permSet: new Set([
        'reconciliation:import_settlement_bank',
        'reconciliation:allocate_bank_receipt',
      ]),
    }),
  };
  return { service: new SettlementBatchesService(db as never, rbac as never), writes };
}

async function outcome(run: () => Promise<unknown>) {
  try {
    await run();
    return 'ok';
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return `${err.getStatus()} ${err.code}`;
  }
}

const day = new Date('2026-11-07T00:00:00Z');
const routes = {
  create: (s: SettlementBatchesService) =>
    s.create(
      actor,
      PERIOD,
      {
        external_batch_ref: 'GHN-2',
        carrier_reported_amount_vnd: 500,
        carrier_reported_waybill_count: null,
      },
      'c'
    ),
  'carrier-transfer': (s: SettlementBatchesService) =>
    s.reportTransfer(actor, PERIOD, BATCH, day, 'c'),
  'bank-match': (s: SettlementBatchesService) =>
    s.recordBankMatch(
      actor,
      PERIOD,
      BATCH,
      { received_amount_vnd: 900, reason: 'fixture', expected_version: 0 },
      'c'
    ),
};

const outside: Record<string, Grants> = {
  'another carrier account': { carrier_account_scopes: [OTHER_ACCOUNT], warehouse_scopes: ['*'] },
  'a warehouse the account is not in': {
    carrier_account_scopes: ['*'],
    warehouse_scopes: ['WH-1'],
  },
  'no grants at all': { carrier_account_scopes: [], warehouse_scopes: [] },
};

for (const [route, run] of Object.entries(routes)) {
  test(`AC-BAT-02-07 ${route}: a period outside the actor grants is the unknown-period 404, nothing written`, async () => {
    for (const [label, grants] of Object.entries(outside)) {
      // A closed period too: the out-of-grant 404 never reveals the period status.
      for (const status of ['OPEN', 'CLOSED']) {
        const h = harness(grants, status);
        assert.equal(await outcome(() => run(h.service)), '404 NOT_FOUND', `${label} ${status}`);
        assert.deepEqual(h.writes, [], `${label} ${status}`);
      }
    }
    // Control: the same write inside the grants goes through, with one audit row.
    for (const scopes of [[ACCOUNT], ['*']]) {
      const h = harness({ carrier_account_scopes: scopes, warehouse_scopes: ['*'] });
      assert.equal(await outcome(() => run(h.service)), 'ok', scopes.join());
      assert.equal(h.writes.filter((w) => w === 'audit').length, 1);
    }
  });
}
