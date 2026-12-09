import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentCreateCommand } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { bulkCreateInput, rowKey, summarize } from './shipment-bulk-create-policy';
import { ShipmentBulkCreateService } from './shipment-bulk-create.service';
import type { ShipmentCreateService } from './shipment-create.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const SHOP = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const ACCOUNT = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const draft = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = { userId: SHOP, merchantId: SHOP, role: 'OWNER' } as never;
const KEY = 'bulk-test-key-0001';

function fieldErrors(run: () => unknown) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return (error.fields ?? []).map((f) => `${f.field}:${f.code}`).sort();
  }
  return assert.fail('expected VALIDATION_ERROR');
}

function view(draft_id: string, status: ShipmentCreateCommand['status']): ShipmentCreateCommand {
  return {
    command_id: ACCOUNT,
    draft_id,
    draft_version: 1,
    carrier_account_id: ACCOUNT,
    client_reference: `SD${'A'.repeat(32)}`,
    status,
    attempt: 1,
    waybill_code: status === 'CREATED' ? 'GHN1' : null,
    failure_code: status === 'CREATE_FAILED' ? 'CARRIER_REJECTED' : null,
    next_action: null,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
  };
}

/** A shop with one stored batch table and scripted per-draft create answers. */
function harness(answers: Record<string, () => unknown>) {
  const batches: { id: string; idempotency_key: string; request_hash: string }[] = [];
  const keys: string[] = [];
  /** Idempotency keys that already name a FEAT-SHP-02 command (an earlier run sent them). */
  const commandKeys = new Set<string>();
  const tx = {
    productCapability: capabilities,
    shipmentCreateCommand: {
      findFirst: async ({ where }: { where: { merchant_id: string; idempotency_key: string } }) =>
        where.merchant_id === SHOP && commandKeys.has(where.idempotency_key) ? { id: SHOP } : null,
    },
    user: { findFirst: async () => null },
    auditLog: { create: async () => ({}) },
    shipmentBulkCreateBatch: {
      findFirst: async ({ where }: { where: { idempotency_key: string } }) =>
        batches.find((b) => b.idempotency_key === where.idempotency_key) ?? null,
      create: async ({ data }: { data: (typeof batches)[number] }) => (batches.push(data), data),
    },
  };
  const db = { extended: { $transaction: (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: actor,
      permSet: new Set([SHIPMENT_DRAFT_PERMISSION]),
    }),
  };
  const commands = {
    create: async (_a: unknown, id: string, _b: unknown, key: string) => {
      keys.push(key);
      return { data: answers[id]() };
    },
  } as unknown as ShipmentCreateService;
  const service = new ShipmentBulkCreateService(db as never, rbac as never, commands);
  return { service, batches, keys, commandKeys };
}

const row = (n: number, version = 1) => ({
  draft_id: draft(n),
  version,
  carrier_account_id: ACCOUNT,
});

describe('FEAT-SHP-03 bulk create input (AC-SHP-03-03)', () => {
  it('lists every problem in every row, and a repeated draft, before anything is sent', () => {
    assert.deepEqual(bulkCreateInput({ rows: [row(1), row(2, 3)] }), [row(1), row(2, 3)]);
    assert.deepEqual(
      fieldErrors(() =>
        bulkCreateInput({
          rows: [
            row(1),
            { draft_id: 'x', version: 1.5, carrier_account_id: ACCOUNT, note: 'n' },
            { ...row(1), draft_id: draft(1).toUpperCase() },
          ],
          extra: true,
        })
      ),
      [
        'extra:UNKNOWN_FIELD',
        'rows[1].draft_id:INVALID',
        'rows[1].note:UNKNOWN_FIELD',
        'rows[1].version:NON_INTEGER_NUMBER',
        'rows[2].draft_id:DUPLICATE_DRAFT',
      ]
    );
    assert.deepEqual(
      fieldErrors(() => bulkCreateInput({ rows: [] })),
      ['rows:INVALID']
    );
    const many = Array.from({ length: 21 }, (_, i) => row(i));
    assert.deepEqual(
      fieldErrors(() => bulkCreateInput({ rows: many })),
      ['rows:INVALID']
    );
  });
});

describe('FEAT-SHP-03 per-row outcome (AC-SHP-03-01, AC-SHP-03-02)', () => {
  it('answers every row in order: a command state, a refusal, or not confirmed', async () => {
    const { service, keys } = harness({
      [draft(1)]: () => view(draft(1), 'CREATED'),
      [draft(2)]: () => {
        throw new CanonicalApiException(
          409,
          'VERSION_CONFLICT',
          'm',
          false,
          'RELOAD_DRAFT',
          [],
          0,
          {
            current_version: 4,
          }
        );
      },
      [draft(3)]: () => view(draft(3), 'CREATE_OUTCOME_UNKNOWN'),
      [draft(4)]: () => {
        throw new Error('connection reset');
      },
    });
    const body = { rows: [row(1), row(2), row(3), row(4)] };
    const { data } = await service.create(actor, body, KEY, 'cid');
    assert.deepEqual(
      data.rows.map((r) => [r.index, r.draft_id, r.outcome, r.command?.status ?? r.error?.code]),
      [
        [0, draft(1), 'COMMAND', 'CREATED'],
        [1, draft(2), 'REJECTED', 'VERSION_CONFLICT'],
        [2, draft(3), 'COMMAND', 'CREATE_OUTCOME_UNKNOWN'],
        [3, draft(4), 'NOT_CONFIRMED', 'ROW_NOT_CONFIRMED'],
      ]
    );
    assert.equal(data.rows[1].error?.current_version, 4);
    assert.equal(data.rows[3].error?.next_action, 'REPEAT_BATCH');
    assert.deepEqual(data.summary, {
      total: 4,
      created: 1,
      create_failed: 0,
      outcome_unknown: 1,
      creating: 0,
      rejected: 1,
      not_confirmed: 1,
    });
    assert.deepEqual(
      keys,
      [0, 1, 2, 3].map((i) => rowKey(data.batch_id, i))
    );
  });

  it('a replay reuses the batch and every row key; other rows under the key conflict', async () => {
    const { service, batches, keys } = harness({
      [draft(1)]: () => view(draft(1), 'CREATING'),
      [draft(2)]: () => view(draft(2), 'CREATE_FAILED'),
    });
    const body = { rows: [row(1), row(2)] };
    const first = await service.create(actor, body, KEY, 'cid');
    const again = await service.create(actor, body, KEY, 'cid');
    assert.equal(batches.length, 1);
    assert.equal(again.data.batch_id, first.data.batch_id);
    assert.deepEqual(keys.slice(2), keys.slice(0, 2));
    await assert.rejects(
      service.create(actor, { rows: [row(2), row(1)] }, KEY, 'cid'),
      (e: CanonicalApiException) => e.code === 'IDEMPOTENCY_CONFLICT'
    );
    assert.equal(keys.length, 4);
    assert.equal(summarize(again.data.rows).creating, 1);
  });

  it('a refusal on a replay of a row that already has a command is never REJECTED', async () => {
    let lostAccess = false;
    const { service, keys, commandKeys } = harness({
      [draft(1)]: () => {
        if (!lostAccess) return view(draft(1), 'CREATE_OUTCOME_UNKNOWN');
        // FEAT-SHP-02 replay: the actor lost the account grant before reconcile (its D5).
        throw new CanonicalApiException(
          400,
          'VALIDATION_ERROR',
          'm',
          false,
          'CHOOSE_ANOTHER_ACCOUNT',
          [{ field: 'carrier_account_id', code: 'ACCOUNT_NOT_USABLE', message: 'm' }]
        );
      },
      [draft(2)]: () => {
        throw new CanonicalApiException(409, 'VERSION_CONFLICT', 'm', false, 'RELOAD_DRAFT');
      },
    });
    const body = { rows: [row(1), row(2)] };
    const first = await service.create(actor, body, KEY, 'cid');
    commandKeys.add(keys[0]);
    lostAccess = true;
    const { data } = await service.create(actor, body, KEY, 'cid');
    assert.equal(data.batch_id, first.data.batch_id);
    assert.deepEqual(
      data.rows.map((r) => [r.outcome, r.error?.code, r.error?.fields[0]?.code]),
      [
        ['NOT_CONFIRMED', 'VALIDATION_ERROR', 'ACCOUNT_NOT_USABLE'],
        ['REJECTED', 'VERSION_CONFLICT', undefined],
      ]
    );
    assert.equal(data.summary.rejected, 1);
    assert.equal(data.summary.not_confirmed, 1);
  });
});

describe('FEAT-ADM-06 BULK_IMPORT capability', () => {
  it('a shop without BULK_IMPORT cannot bulk-create; no batch or command is made', async () => {
    capabilities.disable('BULK_IMPORT');
    try {
      const { service, batches, keys } = harness({});
      const body = { rows: [row(1)] };
      await assert.rejects(
        service.create(
          { userId: SHOP, merchantId: SHOP, role: 'OWNER' } as never,
          body,
          KEY,
          'cid'
        ),
        (e: unknown) =>
          e instanceof CanonicalApiException &&
          e.getStatus() === 403 &&
          e.code === 'CAPABILITY_DISABLED'
      );
      assert.deepEqual([batches.length, keys.length], [0, 0]);
    } finally {
      capabilities.reset();
    }
  });
});
