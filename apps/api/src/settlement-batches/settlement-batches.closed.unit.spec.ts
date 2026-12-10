import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SettlementBatch } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { SettlementBatchesService } from './settlement-batches.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const PERIOD = '33333333-3333-4333-8333-333333333333';
const BATCH = '22222222-2222-4222-8222-222222222222';
const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actor = { userId: 'u1', merchantId: SHOP } as never;

/** The batch belongs to the period; only the period status varies. */
function serviceWith(status: string) {
  const writes: string[] = [];
  const locks: string[] = [];
  const timestamp = new Date('2026-11-07T00:00:00Z');
  const batch = {
    id: BATCH,
    merchant_id: SHOP,
    period_id: PERIOD,
    carrier_account_id: ACC,
    external_batch_ref: 'B-7',
    carrier_reported_amount_vnd: 5n,
    carrier_reported_waybill_count: null,
    carrier_transfer_status: 'NOT_REPORTED',
    carrier_reported_on: null,
    bank_status: 'NO_DATA',
    bank_received_amount_vnd: null,
    bank_observation_version: 0,
    created_at: timestamp,
    updated_at: timestamp,
  };
  const tx = {
    user: { findFirst: async () => ({ role: 'OWNER', custom_role_id: null }) },
    auditPeriod: { findFirst: async () => ({ id: PERIOD, carrier_account_id: ACC }) },
    async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const sql = strings.join('?');
      if (sql.includes('pg_advisory_xact_lock')) {
        locks.push(`reference:${values.join()}`);
        return [{ locked: 1 }];
      }
      if (sql.includes('FROM audit_periods')) {
        locks.push(sql.includes('FOR SHARE') ? 'period:share' : 'period');
        return [{ carrier_account_id: ACC, status }];
      }
      if (sql.includes('JOIN bank_allocations')) return [];
      return [{ id: BATCH }];
    },
    settlementBatch: {
      create: async () => {
        writes.push('create');
        return batch;
      },
      update: async ({ data }: { data: Partial<Pick<SettlementBatch, keyof typeof batch>> }) => {
        writes.push('update');
        return { ...batch, ...data };
      },
      findFirstOrThrow: async () => batch,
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
  return { service: new SettlementBatchesService(db as never, rbac as never), writes, locks };
}

test('AC-BAT-03-07 every batch writer refuses a CLOSED period with 409 PERIOD_CLOSED, nothing written', async () => {
  const day = new Date('2026-11-07T00:00:00Z');
  const input = {
    external_batch_ref: 'B-7',
    carrier_reported_amount_vnd: 5,
    carrier_reported_waybill_count: null,
  };
  const writers = {
    create: (s: SettlementBatchesService) => s.create(actor, PERIOD, input as never, 'c'),
    reportTransfer: (s: SettlementBatchesService) =>
      s.reportTransfer(actor, PERIOD, BATCH, day, 'c'),
    recordBankMatch: (s: SettlementBatchesService) =>
      s.recordBankMatch(
        actor,
        PERIOD,
        BATCH,
        { received_amount_vnd: 5, reason: 'fixture', expected_version: 0 },
        'c'
      ),
  };
  for (const [name, write] of Object.entries(writers)) {
    const { service, writes, locks } = serviceWith('CLOSED');
    await assert.rejects(
      () => write(service),
      (err: unknown) => {
        assert.ok(err instanceof CanonicalApiException, name);
        assert.equal(err.getStatus(), 409, name);
        assert.equal(err.code, 'PERIOD_CLOSED', name);
        return true;
      }
    );
    assert.deepEqual(writes, [], name);
    // D8: the status is read under the period row lock that a close must wait for. D11: a
    // registration first takes the reference lock the allocation guard takes, then the period row.
    const reference = `reference:bnk03:${SHOP}:${ACC}:B-7`;
    assert.deepEqual(
      locks,
      name === 'create' ? [reference, 'period:share'] : ['period:share'],
      name
    );
  }
  // The same writers in an OPEN period write.
  for (const [name, write] of Object.entries(writers)) {
    const { service, writes } = serviceWith('OPEN');
    const response = await write(service);
    assert.equal(response.id, BATCH, name);
    assert.deepEqual(writes, [name === 'create' ? 'create' : 'update', 'audit'], name);
  }
});
