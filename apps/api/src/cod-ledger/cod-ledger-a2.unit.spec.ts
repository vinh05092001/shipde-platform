import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { type BatchHit, bankLeg } from './cod-bank-leg';
import { ledgerQuery } from './cod-ledger-input';
import { ledgerSummary } from './cod-ledger-summary';

const IMPORT = '00000000-0000-4000-8000-000000000001';
const hit = (net: bigint, allocated: bigint, batch_ref = 'B1', shipment_id = 's-1'): BatchHit => ({
  shipment_id,
  carrier_statement_import_id: IMPORT,
  batch_ref,
  line_cod_vnd: 100_000n,
  net_vnd: net,
  allocated_vnd: allocated,
});
const status = (granted: boolean, hits: BatchHit[]) =>
  bankLeg('s-1', granted, hits).leg.bank_status;

test('AC-COD-01-10 the bank status follows the one batch allocations against its net', () => {
  assert.equal(status(true, []), 'NOT_IN_BATCH');
  assert.equal(status(true, [hit(90_000n, 0n, 'B9', 's-other')]), 'NOT_IN_BATCH');
  assert.equal(status(true, [hit(90_000n, 0n)]), 'AWAITING_BANK');
  assert.equal(status(true, [hit(90_000n, 89_999n)]), 'PARTIALLY_RECEIVED');
  assert.equal(status(true, [hit(90_000n, 90_000n)]), 'RECEIVED');
  // A later revision lowered the net below what is allocated: the whole net is still evidenced.
  assert.equal(status(true, [hit(80_000n, 90_000n)]), 'RECEIVED');
  assert.equal(status(true, [hit(0n, 0n)]), 'NO_TRANSFER_DUE');
  assert.equal(status(true, [hit(-5_000n, 0n)]), 'NO_TRANSFER_DUE');
  assert.equal(status(true, [hit(90_000n, 90_000n), hit(50_000n, 0n, 'B2')]), 'MULTIPLE_BATCHES');
});

test('AC-COD-01-10 only a fully evidenced batch gives a received amount, never a prorated one', () => {
  const received = bankLeg('s-1', true, [hit(90_000n, 90_000n)]);
  assert.deepEqual(received.leg, {
    shipment_id: 's-1',
    bank_status: 'RECEIVED',
    bank_received_cod_vnd: 100_000,
    bank_batch: {
      batch_ref: 'B1',
      carrier_statement_import_id: IMPORT,
      net_vnd: 90_000,
      allocated_vnd: 90_000,
    },
  });
  assert.equal(received.received, 100_000n);
  const partial = bankLeg('s-1', true, [hit(90_000n, 45_000n)]);
  assert.equal(partial.leg.bank_received_cod_vnd, null);
  assert.equal(partial.received, null);
  assert.deepEqual(partial.leg.bank_batch?.allocated_vnd, 45_000);
  const twice = bankLeg('s-1', true, [hit(90_000n, 90_000n), hit(50_000n, 50_000n, 'B2')]);
  assert.equal(twice.leg.bank_batch, null);
  assert.equal(twice.leg.bank_received_cod_vnd, null);
  // A batch net that cannot be computed, or an amount outside the safe range, fails closed.
  assert.throws(() => bankLeg('s-1', true, [{ ...hit(1n, 0n), net_vnd: null }]), RangeError);
  assert.throws(() => bankLeg('s-1', true, [hit(2n ** 60n, 2n ** 60n)]), RangeError);
});

test('AC-COD-01-11 an account outside the caller grants shows no batch figure', () => {
  const leg = bankLeg('s-1', false, [hit(90_000n, 90_000n)]).leg;
  assert.deepEqual(leg, {
    shipment_id: 's-1',
    bank_status: 'RESTRICTED',
    bank_received_cod_vnd: null,
    bank_batch: null,
  });
});

function fields(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    const body = error.getResponse() as { error: { code: string; fields?: { field: string }[] } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.ok(!JSON.stringify(body).includes('2026-02-30'));
    return (body.error.fields ?? []).map((f) => f.field);
  }
  assert.fail('expected a validation error');
}

test('AC-COD-01-12 the period follows the dashboard window and names the failing field', () => {
  const now = new Date('2026-12-04T05:00:00Z');
  assert.equal(ledgerQuery({}, now).period, undefined);
  const period = ledgerQuery({ from: '2026-11-01', to: '2026-11-30', page: '2' }, now);
  assert.equal(period.page, 2);
  assert.deepEqual(period.period, {
    from: '2026-11-01',
    to: '2026-11-30',
    // Vietnam days (UTC+7): 2026-11-01 starts at 2026-10-31T17:00Z; the end is exclusive.
    start: new Date('2026-10-31T17:00:00.000Z'),
    end: new Date('2026-11-30T17:00:00.000Z'),
  });
  // `to` alone: the 30 days ending on it; `from` alone: up to today in Vietnam.
  assert.equal(ledgerQuery({ to: '2026-11-30' }, now).period?.from, '2026-11-01');
  assert.equal(ledgerQuery({ from: '2026-11-20' }, now).period?.to, '2026-12-04');
  assert.deepEqual(
    fields(() => ledgerQuery({ from: '2026-02-30' }, now)),
    ['from']
  );
  assert.deepEqual(
    fields(() => ledgerQuery({ from: '2026-11-30', to: '2026-11-01' }, now)),
    ['from']
  );
  assert.deepEqual(
    fields(() => ledgerQuery({ from: '2026-01-01', to: '2026-11-30' }, now)),
    ['to']
  );
  assert.deepEqual(
    fields(() => ledgerQuery({ from: ['2026-11-01', '2026-11-02'] }, now)),
    ['from']
  );
  assert.deepEqual(
    fields(() => ledgerQuery({ period: '30d' }, now)),
    ['query']
  );
});

test('AC-COD-01-13 the summary counts every line per state and never sums two statements', () => {
  const lines = [
    { id: 'm', cod_amount: 100_000n, received: 100_000n },
    { id: 's', cod_amount: 200_000n, received: null },
    { id: 'a', cod_amount: 50_000n, received: null },
    { id: 'x', cod_amount: 70_000n, received: 70_000n },
  ];
  const reports = [
    { shipment_id: 'm', statement_id: 'st-1', cod_vnd: 100_000n },
    { shipment_id: 's', statement_id: 'st-1', cod_vnd: 150_000n },
    { shipment_id: 'x', statement_id: 'st-1', cod_vnd: 70_000n },
    { shipment_id: 'x', statement_id: 'st-2', cod_vnd: 70_000n },
  ];
  const summary = ledgerSummary({ from: '2026-11-01', to: '2026-11-30' }, lines, reports);
  assert.equal(summary.from, '2026-11-01');
  assert.equal(summary.to, '2026-11-30');
  const row = (state: string) => summary.states.find((s) => s.state === state)?.totals;
  assert.deepEqual(
    summary.states.map((s) => s.state),
    ['AWAITING_CARRIER_REPORT', 'MATCHED', 'SHORT', 'OVER', 'MULTIPLE_STATEMENTS']
  );
  assert.deepEqual(row('MATCHED'), {
    shipment_count: 1,
    expected_cod_vnd: 100_000,
    carrier_reported_cod_vnd: 100_000,
    bank_received_count: 1,
    bank_received_cod_vnd: 100_000,
  });
  assert.equal(row('SHORT')?.carrier_reported_cod_vnd, 150_000);
  assert.deepEqual(row('OVER'), {
    shipment_count: 0,
    expected_cod_vnd: 0,
    carrier_reported_cod_vnd: 0,
    bank_received_count: 0,
    bank_received_cod_vnd: 0,
  });
  assert.equal(row('AWAITING_CARRIER_REPORT')?.carrier_reported_cod_vnd, null);
  // Two statements report 70 000 each: never summed into 140 000.
  assert.equal(row('MULTIPLE_STATEMENTS')?.carrier_reported_cod_vnd, null);
  assert.equal(row('MULTIPLE_STATEMENTS')?.bank_received_cod_vnd, 70_000);
  assert.deepEqual(summary.total, {
    shipment_count: 4,
    expected_cod_vnd: 420_000,
    carrier_reported_cod_vnd: 250_000,
    bank_received_count: 2,
    bank_received_cod_vnd: 170_000,
  });
});
