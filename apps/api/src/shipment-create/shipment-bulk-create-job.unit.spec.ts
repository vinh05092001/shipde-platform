import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentCreateCommand } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { JOB_STALE_MS } from './shipment-bulk-create-job-view';
import { ShipmentBulkCreateJobService } from './shipment-bulk-create-job.service';
import { bulkCreateInput, jobRowKey } from './shipment-bulk-create-policy';
import { ShipmentBulkCreateService } from './shipment-bulk-create.service';
import type { ShipmentCreateService } from './shipment-create.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const SHOP = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const OTHER: string = '7a2d3b6f-1c2e-4d66-8b5a-3e8f9cad1b22';
const ACCOUNT = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const draft = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = { userId: SHOP, merchantId: SHOP, role: 'OWNER' } as never;
const colleague = { userId: OTHER, merchantId: SHOP, role: 'OWNER' } as never;
const KEY = 'bulk-job-key-0001';
const row = (n: number) => ({ draft_id: draft(n), version: 1, carrier_account_id: ACCOUNT });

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
    failure_code: null,
    next_action: null,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
  };
}

type Job = Record<string, any>;
type Stored = {
  job_id: string;
  row_index: number;
  merchant_id: string;
  outcome: string;
  result: any;
};

/** An in-memory shop: job and job-row tables, audit rows and scripted per-draft create answers. */
function harness(answers: Record<string, () => unknown>) {
  const jobs: Job[] = [];
  const stored: Stored[] = [];
  const audits: string[] = [];
  const keys: string[] = [];
  const match = (r: Job, where: Job) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' && 'not' in v ? r[k] !== v.not : r[k] === v
    );
  const db: any = {
    productCapability: capabilities,
    shipmentCreateCommand: { findFirst: async () => null },
    user: { findFirst: async () => null },
    auditLog: { create: async ({ data }: Job) => audits.push(data.action) },
    shipmentBulkCreateJob: {
      findFirst: async ({ where }: Job) => jobs.find((j) => match(j, where)) ?? null,
      create: async ({ data }: Job) => (jobs.push({ ...data, created_at: new Date() }), data),
      updateMany: async ({ where, data }: Job) => {
        const hit = jobs.filter((j) => match(j, where));
        for (const j of hit) Object.assign(j, data);
        return { count: hit.length };
      },
    },
    shipmentBulkCreateJobRow: {
      findMany: async ({ where }: Job) => stored.filter((r) => match(r, where)),
      count: async ({ where }: Job) => stored.filter((r) => match(r, where)).length,
      upsert: async ({ where, create, update }: Job) => {
        const { job_id, row_index } = where.job_id_row_index;
        const prior = stored.find((r) => r.job_id === job_id && r.row_index === row_index);
        if (prior) Object.assign(prior, update);
        else stored.push(create);
      },
    },
  };
  db.extended = { $transaction: (run: (t: unknown) => unknown) => run(db) };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: unknown) => ({
      actorSnapshot: actor,
      permSet: new Set([SHIPMENT_DRAFT_PERMISSION]),
    }),
  };
  const commands = {
    create: async (_a: unknown, id: string, _b: unknown, key: string) => {
      keys.push(key);
      return { data: await answers[id]() };
    },
  } as unknown as ShipmentCreateService;
  const bulk = new ShipmentBulkCreateService(db, rbac as never, commands);
  const service = new ShipmentBulkCreateJobService(db, rbac as never, bulk);
  return { service, jobs, stored, audits, keys };
}

describe('FEAT-SHP-03 A2 background job (AC-SHP-03-05)', () => {
  it('accepts up to 100 rows; the synchronous route keeps its 20-row cap', () => {
    const many = Array.from({ length: 100 }, (_, i) => row(i));
    assert.equal(bulkCreateInput({ rows: many }, 100).length, 100);
    assert.throws(() => bulkCreateInput({ rows: [...many, row(100)] }, 100));
    assert.throws(() => bulkCreateInput({ rows: many.slice(0, 21) }));
  });

  it('answers RUNNING at once, then stores every row answer in order and completes', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { service, stored, keys, audits } = harness({
      [draft(1)]: () => view(draft(1), 'CREATED'),
      [draft(2)]: () => {
        throw new CanonicalApiException(409, 'VERSION_CONFLICT', 'm', false, 'RELOAD_DRAFT');
      },
      [draft(3)]: () => gate.then(() => view(draft(3), 'CREATE_OUTCOME_UNKNOWN')),
    });
    const body = { rows: [row(1), row(2), row(3)] };
    const started = await service.start(owner, body, KEY, 'cid');
    const id = started.data.job_id;
    assert.deepEqual(
      [started.data.status, started.data.next_action, started.data.progress.total],
      ['RUNNING', 'POLL', 3]
    );
    await new Promise((r) => setTimeout(r, 5));
    const mid = await service.get(owner, id, 'cid');
    assert.equal(mid.data.status, 'RUNNING');
    assert.equal(mid.data.progress.processed, 2);
    release();
    await service.idle();
    const done = await service.get(owner, id, 'cid');
    assert.deepEqual(
      done.data.rows.map((r) => [r.index, r.outcome, r.command?.status ?? r.error?.code]),
      [
        [0, 'COMMAND', 'CREATED'],
        [1, 'REJECTED', 'VERSION_CONFLICT'],
        [2, 'COMMAND', 'CREATE_OUTCOME_UNKNOWN'],
      ]
    );
    assert.deepEqual([done.data.status, done.data.next_action], ['COMPLETED', null]);
    assert.ok(done.data.completed_at);
    assert.equal(done.data.summary?.created, 1);
    assert.equal(stored.length, 3);
    assert.deepEqual(keys.sort(), [0, 1, 2].map((i) => jobRowKey(id, i)).sort());
    assert.deepEqual(audits, ['SHIPMENT_BULK_CREATE_JOB_REQUESTED']);
  });

  it('a job is visible only to its creator in the session shop', async () => {
    const { service } = harness({ [draft(1)]: () => view(draft(1), 'CREATED') });
    const { data } = await service.start(owner, { rows: [row(1)] }, KEY, 'cid');
    await service.idle();
    const missing = (e: CanonicalApiException) => e.code === 'RESOURCE_NOT_FOUND';
    await assert.rejects(service.get(colleague, data.job_id, 'cid'), missing);
    const foreign = { userId: SHOP, merchantId: OTHER, role: 'OWNER' } as never;
    await assert.rejects(service.get(foreign, data.job_id, 'cid'), missing);
    await assert.rejects(service.get(owner, 'not-a-uuid', 'cid'), missing);
  });
});

describe('FEAT-SHP-03 A2 resume on repeat (AC-SHP-03-07)', () => {
  it('a stalled job is taken over once and runs only rows without an answer', async () => {
    const { service, jobs, stored, keys, audits } = harness({
      [draft(1)]: () => view(draft(1), 'CREATED'),
      [draft(2)]: () => view(draft(2), 'CREATED'),
    });
    const body = { rows: [row(1), row(2)] };
    const { data } = await service.start(owner, body, KEY, 'cid');
    await service.idle();
    // Simulate a runner that stopped after row 0: row 1 unanswered, lease old.
    stored.splice(
      stored.findIndex((r) => r.row_index === 1),
      1
    );
    Object.assign(jobs[0], {
      status: 'RUNNING',
      completed_at: null,
      heartbeat_at: new Date(Date.now() - JOB_STALE_MS - 1),
    });
    assert.equal((await service.get(owner, data.job_id, 'cid')).data.status, 'STALLED');
    const before = keys.length;
    const again = await service.start(owner, body, KEY, 'cid');
    assert.equal(again.data.job_id, data.job_id);
    await service.idle();
    assert.deepEqual(keys.slice(before), [jobRowKey(data.job_id, 1)]);
    const done = await service.get(owner, data.job_id, 'cid');
    assert.deepEqual([done.data.status, done.data.progress.processed], ['COMPLETED', 2]);
    assert.deepEqual(audits, [
      'SHIPMENT_BULK_CREATE_JOB_REQUESTED',
      'SHIPMENT_BULK_CREATE_JOB_RESUMED',
    ]);
    // A finished job with confirmed rows is only returned: nothing runs again.
    await service.start(owner, body, KEY, 'cid');
    await service.idle();
    assert.equal(keys.length, before + 1);
  });

  it('a finished job re-runs only its NOT_CONFIRMED rows under the same keys', async () => {
    let down = true;
    const { service, keys } = harness({
      [draft(1)]: () => view(draft(1), 'CREATED'),
      [draft(2)]: () => {
        if (down) throw new Error('connection reset');
        return view(draft(2), 'CREATED');
      },
    });
    const body = { rows: [row(1), row(2)] };
    const { data } = await service.start(owner, body, KEY, 'cid');
    await service.idle();
    const first = await service.get(owner, data.job_id, 'cid');
    assert.deepEqual([first.data.status, first.data.next_action], ['COMPLETED', 'REPEAT_BATCH']);
    assert.equal(first.data.rows[1].outcome, 'NOT_CONFIRMED');
    down = false;
    await service.start(owner, body, KEY, 'cid');
    await service.idle();
    assert.deepEqual(keys.slice(2), [jobRowKey(data.job_id, 1)]);
    const done = await service.get(owner, data.job_id, 'cid');
    assert.deepEqual(
      [done.data.next_action, done.data.summary?.created, done.data.rows.length],
      [null, 2, 2]
    );
  });

  it('the key with other rows or from another user conflicts and nothing runs', async () => {
    const { service, keys, jobs } = harness({
      [draft(1)]: () => view(draft(1), 'CREATED'),
      [draft(2)]: () => view(draft(2), 'CREATED'),
    });
    await service.start(owner, { rows: [row(1)] }, KEY, 'cid');
    await service.idle();
    const conflictOf = (e: CanonicalApiException) => e.code === 'IDEMPOTENCY_CONFLICT';
    await assert.rejects(service.start(owner, { rows: [row(2)] }, KEY, 'cid'), conflictOf);
    await assert.rejects(service.start(colleague, { rows: [row(1)] }, KEY, 'cid'), conflictOf);
    await service.idle();
    assert.equal(keys.length, 1);
    assert.equal(jobs.length, 1);
  });
});
