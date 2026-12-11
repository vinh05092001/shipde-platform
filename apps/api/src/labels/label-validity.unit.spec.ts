import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ShipmentCancelRequest } from '@prisma/client';
import { recordOutcome } from '../shipment-cancel/cancel-store';
import { VOID_REASONS, labelValidity, readLabelValidity, voidLabel } from './label-validity';

const waybill = { carrier_code: 'GHN', tracking_code: 'TRK1' } as const;
const SHIPMENT = '0b4d6c3e-6f43-4f3e-9f0a-4f8f3e2a9c11';
const VALID = { label_status: 'VALID', void_reason: null };
const CANCELLED = { label_status: 'VOID', void_reason: 'SHIPMENT_CANCELLED' };

test('AC-LBL-03-01: a cancelled shipment or a voided waybill has no usable label', () => {
  assert.deepEqual(labelValidity(['PICKING', 'IN_TRANSIT'], waybill, []), VALID);
  assert.deepEqual(labelValidity(['DELIVERED'], waybill, []), VALID);
  // Either the stored status or the tracked one being CANCELLED voids it, even with no void row.
  assert.deepEqual(labelValidity(['PICKING', 'CANCELLED'], waybill, []), CANCELLED);
  assert.deepEqual(labelValidity(['CANCELLED', 'DRAFT'], waybill, []), CANCELLED);
  assert.deepEqual(labelValidity(['DRAFT'], waybill, []), VALID);
  assert.deepEqual(labelValidity(['DRAFT', 'PICKING'], waybill, []), VALID);
  assert.deepEqual(labelValidity(['PICKING'], { ...waybill, tracking_code: ' ' }, []), {
    label_status: 'NOT_CREATED',
    void_reason: null,
  });
  // A switch voids the old waybill only: the new waybill's label is valid.
  const switched = [{ ...waybill, reason: 'CARRIER_SWITCHED' }];
  assert.deepEqual(labelValidity(['DRAFT'], waybill, switched), {
    label_status: 'VOID',
    void_reason: 'CARRIER_SWITCHED',
  });
  assert.deepEqual(
    labelValidity(['PICKING'], { carrier_code: 'GHTK', tracking_code: 'TRK1' }, switched),
    VALID
  );
  assert.deepEqual(
    labelValidity(['PICKING'], { ...waybill, tracking_code: 'TRK2' }, switched),
    VALID
  );
  // An unrecognised stored reason still voids (fail closed).
  assert.deepEqual(labelValidity(['PICKING'], waybill, [{ ...waybill, reason: '?' }]), CANCELLED);
  assert.equal(labelValidity([], waybill, []).label_status, 'NOT_CREATED');
});

/** A transaction double that records the writes recordOutcome and voidLabel make. */
function fakeTx(existingVoid = false) {
  const writes: string[] = [];
  const tx = {
    // FEAT-SHP-06 recordOutcome takes the shipment row lock first (lockShipment).
    $queryRaw: async () => [{ id: SHIPMENT, merchant_id: 'm' }],
    shipmentCancelRequest: { updateMany: async () => ({ count: 1 }) },
    shipment: {
      updateMany: async () => (writes.push('shipment'), { count: 1 }),
      findFirst: async () => ({ ...waybill }),
      // FEAT-SHP-06 A2 source sync: another live shipment keeps the order, so it writes nothing.
      count: async () => 1,
    },
    shipmentEvent: { create: async () => writes.push('event') },
    shipmentLabelVoid: {
      createManyAndReturn: async (args: { data: { reason: string; tracking_code: string }[] }) => {
        writes.push(`void:${args.data[0].reason}:${args.data[0].tracking_code}`);
        return existingVoid ? [] : [{ id: 'v1' }];
      },
    },
    auditLog: {
      create: async (args: { data: { action: string; new_value: object } }) => {
        assert.ok(!JSON.stringify(args.data.new_value).includes('TRK1'), 'no tracking code');
        writes.push(args.data.action);
      },
    },
  };
  return { tx: tx as never, writes };
}

test('AC-LBL-03-02: a carrier-confirmed cancel voids the waybill in the same transaction', async () => {
  const actor = { userId: 'u', merchantId: 'm' } as never;
  const request = {
    id: 'r',
    merchant_id: 'm',
    shipment_id: SHIPMENT,
    reason_code: 'OTHER',
    attempt: 1,
  } as ShipmentCancelRequest;
  const confirmed = fakeTx();
  await recordOutcome(confirmed.tx, actor, request, { kind: 'SUCCEEDED' }, 'not-a-uuid');
  assert.deepEqual(confirmed.writes, [
    'shipment',
    'event',
    'void:SHIPMENT_CANCELLED:TRK1',
    'SHIPMENT_LABEL_VOIDED',
    'SHIPMENT_CANCEL_CANCELLED',
  ]);
  for (const outcome of [
    { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' },
    { kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' },
    { kind: 'OUTCOME_UNKNOWN' },
  ] as const) {
    const other = fakeTx();
    await recordOutcome(other.tx, actor, request, outcome, 'x');
    assert.ok(!other.writes.some((w) => w.startsWith('void')), outcome.kind);
  }
  // A repeated void writes no second audit row.
  const repeat = fakeTx(true);
  const input = { merchant_id: 'm', shipment_id: SHIPMENT, user_id: 'u', correlation_id: 'x' };
  assert.equal(await voidLabel(repeat.tx, { ...input, reason: 'CARRIER_SWITCHED' }), false);
  assert.deepEqual(repeat.writes, ['void:CARRIER_SWITCHED:TRK1']);
});

test('the migration CHECK list equals VOID_REASONS', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../../prisma/migrations/20261204110000_feat_lbl_03_shipment_label_voids/migration.sql'
    ),
    'utf8'
  );
  const match = /"reason" IN \(([^)]*)\)\)/.exec(sql.replace(/\s+/g, ' '));
  assert.ok(match);
  assert.deepEqual(
    [...match[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]),
    [...VOID_REASONS]
  );
});

test('AGENTS.md P1: every query readLabelValidity and voidLabel make is pinned to the merchant', async () => {
  const wheres: [string, unknown][] = [];
  const rec =
    <T>(name: string, result: T) =>
    async (args: { where?: unknown }) => (wheres.push([name, args.where]), result);
  const tx = {
    shipment: { findFirst: rec('shipment', { ...waybill, current_status: 'PICKING' }) },
    shipmentEvent: { findFirst: rec('shipmentEvent', null) },
    shipmentLabelVoid: {
      findMany: rec('shipmentLabelVoid', []),
      createManyAndReturn: async (args: { data: { merchant_id: string }[] }) => (
        wheres.push(['shipmentLabelVoid.create', { merchant_id: args.data[0].merchant_id }]), []
      ),
    },
  } as never;
  assert.deepEqual(await readLabelValidity(tx, 'm', SHIPMENT), VALID);
  await voidLabel(tx, {
    merchant_id: 'm',
    shipment_id: SHIPMENT,
    reason: 'SHIPMENT_CANCELLED',
    user_id: 'u',
    correlation_id: 'x',
  });
  assert.deepEqual(
    wheres.map(([name]) => name),
    ['shipment', 'shipmentEvent', 'shipmentLabelVoid', 'shipment', 'shipmentLabelVoid.create']
  );
  for (const [name, where] of wheres) {
    const w = where as { merchant_id?: string; shipment?: { merchant_id?: string } };
    assert.equal(w.merchant_id ?? w.shipment?.merchant_id, 'm', `${name} is merchant-scoped`);
  }
  // The event table has no tenant column: the relation filter carries the scope.
  assert.deepEqual(wheres[1][1], { shipment_id: SHIPMENT, shipment: { merchant_id: 'm' } });
});
