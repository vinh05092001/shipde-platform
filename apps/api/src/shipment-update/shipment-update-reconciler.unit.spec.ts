import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentUpdateCommand } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { CLAIM_LEASE_MS, RECONCILE_WINDOW_MS } from '../shipment-create/shipment-create-policy';
import { ShipmentUpdateReconciler } from './shipment-update-reconciler';

const ID = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const SHOP = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const ago = (ms: number) => new Date(Date.now() - ms);
const version = (n: number, weight_gram: number) => ({
  version: n,
  weight_gram,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  declared_value_vnd: 0n,
  cod_vnd: 300000n,
  fee_payer: 'SHOP',
  note: null,
});

/** An in-memory shop with one weight update (500 g → 900 g); records every write. */
function world(over: Partial<ShipmentUpdateCommand>, carrier: { lookup?: unknown } = {}) {
  const row: ShipmentUpdateCommand = {
    id: ID,
    merchant_id: SHOP,
    draft_id: SHOP,
    base_version: 1,
    new_version: 2,
    idempotency_key: 'k'.repeat(16),
    request_hash: '0'.repeat(64),
    status: 'UPDATE_OUTCOME_UNKNOWN',
    changed_fields: ['weight_gram'],
    price_affecting: true,
    fee_vnd: null,
    failure_code: null,
    manual_reconciliation: false,
    created_by: SHOP,
    created_at: ago(RECONCILE_WINDOW_MS + 1000),
    updated_at: ago(RECONCILE_WINDOW_MS + 1000),
    ...over,
  };
  const draft = { version: 1 };
  const audits: Record<string, unknown>[] = [];
  const calls = { update: 0, lookup: 0 };
  const tx = {
    shipmentUpdateCommand: {
      findFirstOrThrow: async () => ({ ...row }),
      updateMany: async ({ where, data }: { where: any; data: any }) => {
        if (!where.status.in.includes(row.status) || row.manual_reconciliation) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    shipmentDraft: {
      findFirst: async () => ({
        create_command: { id: SHOP, waybill_code: 'GHN1', carrier_account_id: SHOP },
      }),
      updateMany: async ({ where, data }: { where: any; data: any }) => {
        if (where.version !== draft.version) return { count: 0 };
        draft.version = data.version;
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
    },
    shipmentDraftVersion: { findMany: async () => [version(1, 500), version(2, 900)] },
    auditLog: {
      create: async ({ data }: { data: { action: string; user_id: unknown; new_value: object } }) =>
        audits.push({ action: data.action, user_id: data.user_id, ...data.new_value }),
    },
  };
  const db = {
    extended: { $transaction: (run: (t: typeof tx) => unknown) => run(tx) },
    shipmentUpdateCommand: { findMany: async () => [{ ...row }] },
  } as unknown as PrismaService;
  const gateway = {
    supportsUpdate: () => true,
    update: async () => {
      calls.update++;
      return { kind: 'SUCCEEDED' };
    },
    supportsLookup: () => 'lookup' in carrier,
    lookup: async () => {
      calls.lookup++;
      if (typeof carrier.lookup === 'function') throw new Error('carrier down');
      return carrier.lookup;
    },
  };
  return { row, draft, audits, calls, reconciler: new ShipmentUpdateReconciler(db, gateway) };
}

/** Every [key, primitive value] pair in an audit, at any depth (array items keep their parent key). */
function auditEntries(value: unknown, key = ''): [string, unknown][] {
  if (Array.isArray(value)) return value.flatMap((item) => auditEntries(item, key));
  if (value !== null && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => [
      [k, v] as [string, unknown],
      ...auditEntries(v, k),
    ]);
  return [[key, value]];
}

describe('FEAT-SHP-05 A2 background update reconciler (AC-SHP-05-09)', () => {
  it('settles an unknown update the carrier applied, without sending it again', async () => {
    const answer = { kind: 'FOUND', content: { weight_gram: 900 }, fee_vnd: 41000 };
    const w = world({}, { lookup: answer });
    assert.deepEqual(await w.reconciler.sweep(), { seen: 1, settled: 1, failed: 0 });
    assert.deepEqual([w.row.status, w.row.fee_vnd, w.draft.version], ['UPDATED', 41000n, 2]);
    assert.deepEqual(w.calls, { update: 0, lookup: 1 });
    assert.equal(w.audits.length, 1);
    assert.deepEqual(
      [w.audits[0].action, w.audits[0].user_id, w.audits[0].reconciled],
      ['SHIPMENT_UPDATE_OUTCOME', null, true]
    );
    // The audit holds ids and codes only: no new value (900 g) and no fee (41000) anywhere.
    // Checked per value, not as a substring: random ids in the audit may contain "900".
    const leaked = auditEntries(w.audits).filter(
      ([key, value]) =>
        ['weight_gram', 'fee_vnd'].includes(key) || [900, 41000].includes(Number(value))
    );
    assert.deepEqual(leaked, []);
  });

  it('records the old values past the window as not applied; the old version stays', async () => {
    const w = world({}, { lookup: { kind: 'FOUND', content: { weight_gram: 500 } } });
    assert.equal(await w.reconciler.reconcile({ ...w.row }), true);
    assert.deepEqual([w.row.status, w.row.failure_code], ['UPDATE_FAILED', 'UPDATE_NOT_APPLIED']);
    assert.equal(w.draft.version, 1);
  });

  it('keeps an unanswered lookup for the next tick', async () => {
    const w = world({}, { lookup: () => undefined });
    assert.equal(await w.reconciler.reconcile({ ...w.row }), false);
    assert.deepEqual(
      [w.row.status, w.row.manual_reconciliation],
      ['UPDATE_OUTCOME_UNKNOWN', false]
    );
    assert.equal(w.audits.length, 0);
  });

  it('opens manual settlement on an explicitly unsupported lookup without resending the update', async () => {
    const w = world({}, { lookup: { kind: 'UNSUPPORTED' } });
    assert.equal(await w.reconciler.reconcile({ ...w.row }), true);
    assert.equal(w.row.status, 'UPDATE_OUTCOME_UNKNOWN');
    assert.equal(w.row.manual_reconciliation, true);
    assert.equal(w.draft.version, 1);
    assert.equal(await w.reconciler.reconcile({ ...w.row }), false);
    assert.deepEqual(w.calls, { update: 0, lookup: 1 });
  });

  it('records an abandoned call as unknown, then hands it to a person without lookup', async () => {
    const w = world({ status: 'UPDATING', created_at: ago(CLAIM_LEASE_MS + 1000) });
    assert.equal(await w.reconciler.reconcile({ ...w.row }), true);
    assert.deepEqual([w.row.status, w.row.manual_reconciliation], ['UPDATE_OUTCOME_UNKNOWN', true]);
    assert.deepEqual(
      w.audits.map((a) => a.manual_reconciliation),
      [false, true]
    );
    assert.deepEqual(w.calls, { update: 0, lookup: 0 });
    // A command a person waits on is left alone.
    assert.equal(await w.reconciler.reconcile({ ...w.row }), false);
  });

  it('leaves a call still inside its lease to the request that made it', async () => {
    const w = world({ status: 'UPDATING', created_at: new Date() });
    assert.equal(await w.reconciler.reconcile({ ...w.row }), false);
    assert.equal(w.row.status, 'UPDATING');
  });
});
