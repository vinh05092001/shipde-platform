import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentCreateCommand } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { CLAIM_LEASE_MS, RECONCILE_WINDOW_MS } from './shipment-create-policy';
import { ShipmentCreateReconciler } from './shipment-create-reconciler';

const ID = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const SHOP = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const ago = (ms: number) => new Date(Date.now() - ms);

/** An in-memory shop with one command; records every write the reconciler makes. */
function world(over: Partial<ShipmentCreateCommand>, carrier: { lookup?: unknown } = {}) {
  const row: ShipmentCreateCommand = {
    id: ID,
    merchant_id: SHOP,
    draft_id: SHOP,
    draft_version: 1,
    quote_snapshot_id: null,
    carrier_account_id: SHOP,
    idempotency_key: 'k'.repeat(16),
    request_hash: '0'.repeat(64),
    status: 'CREATE_OUTCOME_UNKNOWN',
    attempt: 1,
    claimed_at: ago(RECONCILE_WINDOW_MS + 1000),
    manual_reconciliation: false,
    waybill_code: null,
    failure_code: null,
    shipment_id: null,
    created_by: SHOP,
    created_at: ago(RECONCILE_WINDOW_MS + 1000),
    updated_at: ago(RECONCILE_WINDOW_MS + 1000),
    ...over,
  };
  const log = { shipments: [] as object[], outbox: [] as object[], audits: [] as string[] };
  const calls = { create: 0, lookup: 0 };
  const tx = {
    shipmentCreateCommand: {
      findFirstOrThrow: async () => ({ ...row }),
      updateMany: async ({ where, data }: { where: any; data: any }) => {
        const open =
          where.attempt === row.attempt &&
          where.manual_reconciliation === row.manual_reconciliation &&
          (!where.status || where.status.in.includes(row.status));
        // The materialise link is unconditional; outcome writes hold an attempt.
        if (where.attempt !== undefined && !open) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    carrierAccount: {
      findFirst: async () => ({
        id: SHOP,
        carrier_code: 'GHN',
        environment: 'sandbox',
        status: 'ACTIVE',
        permission_profile: 'ACTION',
        warehouse_id: null,
      }),
      findFirstOrThrow: async () => ({ carrier_code: 'GHN' }),
    },
    shipmentDraft: {
      updateMany: async () => ({ count: 1 }),
      findFirstOrThrow: async () => ({
        order: { id: SHOP, order_code: 'DH-1', branch_id: null, warehouse_id: null },
      }),
    },
    shipmentDraftVersion: {
      findFirstOrThrow: async () => ({
        weight_gram: 500,
        length_cm: null,
        width_cm: null,
        height_cm: null,
        declared_value_vnd: 1n,
        cod_vnd: 2n,
        fee_payer: 'SHOP',
        note: null,
      }),
    },
    shipment: {
      findFirst: async () => null,
      create: async ({ data }: { data: object }) => {
        log.shipments.push(data);
        return { id: ID };
      },
    },
    outboxEvent: {
      count: async () => log.outbox.length,
      create: async ({ data }: { data: object }) => log.outbox.push(data),
    },
    auditLog: {
      create: async ({ data }: { data: { action: string } }) => log.audits.push(data.action),
    },
  };
  const db = {
    extended: { $transaction: (run: (t: typeof tx) => unknown) => run(tx) },
    shipmentCreateCommand: { findMany: async () => [{ ...row }] },
  } as unknown as PrismaService;
  const gateway = {
    supportsCreate: () => true,
    supportsLookup: () => 'lookup' in carrier,
    create: async () => {
      calls.create++;
      return { kind: 'SUCCEEDED', waybill_code: 'NEVER' };
    },
    lookup: async () => {
      calls.lookup++;
      return carrier.lookup;
    },
  };
  return { row, log, calls, reconciler: new ShipmentCreateReconciler(db, gateway) };
}

describe('FEAT-SHP-02 A2 background reconciler (AC-SHP-02-09)', () => {
  it('confirms a found order as CREATED and writes its shipment, without a create call', async () => {
    const w = world({}, { lookup: { kind: 'FOUND', waybill_code: 'ghn9' } });
    assert.deepEqual(await w.reconciler.sweep(), { seen: 1, settled: 1, failed: 0 });
    assert.deepEqual(
      [w.row.status, w.row.waybill_code, w.row.shipment_id],
      ['CREATED', 'ghn9', ID]
    );
    assert.equal((w.log.shipments[0] as { tracking_code: string }).tracking_code, 'GHN9');
    assert.deepEqual(w.log.audits, ['SHIPMENT_CREATE_OUTCOME']);
    assert.deepEqual(w.calls, { create: 0, lookup: 1 });
  });

  it('keeps a verified not-found past the window for an operator replay; never retries itself', async () => {
    const w = world({}, { lookup: { kind: 'NOT_FOUND' } });
    assert.equal(await w.reconciler.reconcile({ ...w.row }), false);
    assert.equal(w.row.status, 'CREATE_OUTCOME_UNKNOWN');
    assert.deepEqual(w.calls, { create: 0, lookup: 1 });
    assert.deepEqual(w.log.audits, []);
  });

  it('hands a command without lookup support to a person', async () => {
    const w = world({});
    assert.equal(await w.reconciler.reconcile({ ...w.row }), true);
    assert.deepEqual([w.row.status, w.row.manual_reconciliation], ['CREATE_OUTCOME_UNKNOWN', true]);
    assert.equal(w.calls.create, 0);
  });

  it('records a claim past its lease as unknown and notifies once for that attempt', async () => {
    const w = world(
      { status: 'CREATING', claimed_at: ago(CLAIM_LEASE_MS + 1000) },
      { lookup: { kind: 'NOT_FOUND' } }
    );
    assert.equal(await w.reconciler.reconcile({ ...w.row }), true);
    assert.equal(w.row.status, 'CREATE_OUTCOME_UNKNOWN');
    assert.equal(w.log.outbox.length, 1);
    const payload = (w.log.outbox[0] as { payload: { event: string } }).payload;
    assert.equal(payload.event, 'EVT-COM-09-05');
    // Inside the window a not-found proves nothing; the second pass changes nothing and does not re-notify.
    assert.equal(await w.reconciler.reconcile({ ...w.row }), false);
    assert.equal(w.log.outbox.length, 1);
    assert.equal(w.calls.create, 0);
  });

  it('leaves a manual command and a running claim inside its lease alone', async () => {
    const manual = world(
      { manual_reconciliation: true },
      { lookup: { kind: 'FOUND', waybill_code: 'X' } }
    );
    assert.equal(await manual.reconciler.reconcile({ ...manual.row }), false);
    const running = world({ status: 'CREATING', claimed_at: new Date() });
    assert.equal(await running.reconciler.reconcile({ ...running.row }), false);
    assert.deepEqual([manual.calls.lookup, running.calls.lookup], [0, 0]);
  });
});
