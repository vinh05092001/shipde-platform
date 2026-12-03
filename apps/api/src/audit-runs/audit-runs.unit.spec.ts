import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { expectedFeeView } from '../expected-fees/expected-fee-view';
import { feeInputsOf } from './audit-run-snapshot';
import { AuditRunsService } from './audit-runs.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SHIPMENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const OTHER_SHIPMENT = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const CARD = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const NOW = new Date('2026-12-03T10:00:00Z');
const PERMS = ['reconciliation:run_review_audit', 'reconciliation:view_contract_rates'];
const KEY = 'run-key-0000000001';
const tier = (from: number, to: number, base: bigint) => ({
  weight_from_g: from,
  weight_to_g: to,
  base_fee: base,
  step_fee: 0n,
  step_weight_g: 0,
});
const CARD_ROW = {
  id: CARD,
  version: 1,
  effective_from: new Date('2026-11-01T00:00:00Z'),
  effective_to: null,
  volumetric_divisor: 5000,
};

type Row = Record<string, unknown> & { id: string; shipment_id: string; run_number: number };
type Where = Record<string, unknown>;
const dup = () =>
  new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 't' });

/** One shop, one OWNER-like accountant scoped to WH_A; `state.tiers` is the live rate table. */
function fixture(opts: { wh?: string; perms?: string[]; collide?: number } = {}) {
  const state = { tiers: [tier(0, 3000, 22_000n)], collide: opts.collide ?? 0, hide: '' };
  const runs: Row[] = [];
  const audits: Array<{ data: { action: string; new_value: Record<string, unknown> } }> = [];
  const user = {
    ...{ role: 'ACCOUNTANT', custom_role_id: null, merchant_id: SHOP, status: 'active' },
    ...{ store_scopes: ['*'], warehouse_scopes: [WH_A], recipient_province: 'Đà Nẵng' },
  };
  const wh = { id: WH_A, code: 'HN-01', city: 'Hà Nội' };
  const ship = (id: string) => ({
    id,
    order_id: USER,
    carrier_code: 'GHN',
    carrier_account_id: CARD,
    tracking_code: 'GHN123',
    branch_id: null,
    warehouse_id: opts.wh ?? WH_A,
    declared_weight_g: 1200,
    charged_weight_g: null,
    dimensions: { length: 10, width: 10, height: 10, note: 'x' },
    created_at: NOW,
  });
  const match = (row: Row, where: Where) => Object.entries(where).every(([k, v]) => row[k] === v);
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findFirst: async () => user, findUnique: async () => user },
    warehouse: {
      findMany: async () => [wh],
      findFirst: async ({ where }: { where: Where }) => (where.id === wh.id ? wh : null),
    },
    branch: { findMany: async () => [] },
    order: { findFirst: async () => user },
    shipment: {
      findFirst: async ({ where }: { where: Where }) =>
        where.merchant_id === SHOP && [SHIPMENT, OTHER_SHIPMENT].includes(where.id as string)
          ? {
              ...ship(where.id as string),
              ...(where.id === state.hide ? { warehouse_id: 'HCM-01' } : {}),
            }
          : null,
    },
    rateCard: { findMany: async () => [CARD_ROW] },
    rateTier: { findMany: async () => state.tiers },
    auditRun: {
      findFirst: async ({ where }: { where: Where }) =>
        runs
          .filter((r) => match(r, where))
          .sort((a, b) => b.run_number - a.run_number)
          .at(0) ?? null,
      create: async ({ data }: { data: Row }) => {
        if (state.collide > 0) {
          state.collide--;
          throw dup();
        }
        const clash = runs.some(
          (r) =>
            (r.shipment_id === data.shipment_id && r.run_number === data.run_number) ||
            r.idempotency_key === data.idempotency_key
        );
        if (clash) throw dup();
        const row = { ...data, id: randomUUID(), created_at: NOW };
        runs.push(row);
        return structuredClone(row);
      },
    },
    auditLog: { create: async (a: never) => void audits.push(a) },
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: tx.auditLog,
  };
  const perms = new Set(opts.perms ?? PERMS);
  const rbac = {
    getActorPermissions: async () => [...perms],
    lockAndAuthorizeActor: async (_tx: unknown, actor: object) => ({
      actorSnapshot: { ...actor, role: 'ACCOUNTANT' },
      permSet: perms,
    }),
  };
  const service = new AuditRunsService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' } as never;
  return { service, actor, runs, audits, state };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, String(err));
    return [err.getStatus(), (err.getResponse() as { error: { code: string } }).error.code];
  }
  return [200, 'OK'];
}

test('AC-AUD-08-01 a run stores its inputs, rules and the result they reproduce', async () => {
  const f = fixture();
  const { run, created } = await f.service.create(f.actor, SHIPMENT, KEY, randomUUID());
  assert.equal(created, true);
  assert.equal(run.run_number, 1);
  assert.equal(run.previous_run_id, null);
  assert.equal(run.rules.rule_set, 'EXPECTED_BASE_FREIGHT');
  assert.equal(run.rules.rate_date, '2026-12-03');
  assert.deepEqual(run.rules.tiers, [
    { weight_from_g: 0, weight_to_g: 3000, base_fee: 22_000, step_fee: 0, step_weight_g: 0 },
  ]);
  assert.deepEqual(run.inputs.shipment.dimensions, { length: 10, width: 10, height: 10 });
  assert.equal(run.inputs.origin.province, 'Hà Nội');
  assert.equal(run.inputs.route_type, 'INTER_PROVINCE');
  assert.equal(run.result.expected_total, 22_000);
  // D6: the stored result is exactly what the stored snapshot calculates.
  assert.deepEqual(expectedFeeView(feeInputsOf(run)), run.result);
  assert.match(run.input_snapshot_hash, /^[0-9a-f]{64}$/);
  // D8: the audit row keeps ids, numbers and codes only; a non-UUID correlation id is dropped.
  const g = fixture();
  await g.service.create(g.actor, SHIPMENT, KEY, '0912345678');
  const logged = g.audits[0].data;
  assert.equal(logged.action, 'AUDIT_RUN_CREATE');
  assert.equal(logged.new_value.correlation_id, null);
  assert.ok(!JSON.stringify(logged).includes('Hà Nội'));
  assert.ok(!JSON.stringify(logged).includes('GHN123'));
});

test('AC-AUD-08-02 a rerun is a new linked run; the earlier run keeps what it stored', async () => {
  const f = fixture();
  const first = (await f.service.create(f.actor, SHIPMENT, KEY, 'c')).run;
  const stored = structuredClone(f.runs[0]);
  f.state.tiers = [tier(0, 3000, 25_000n)];
  const second = (await f.service.create(f.actor, SHIPMENT, `${KEY}-2`, 'c')).run;
  assert.equal(second.run_number, 2);
  assert.equal(second.previous_run_id, first.id);
  assert.equal(second.result.expected_total, 25_000);
  assert.notEqual(second.input_snapshot_hash, first.input_snapshot_hash);
  assert.equal(f.runs.length, 2);
  assert.deepEqual(f.runs[0], stored);
  const again = await f.service.read(f.actor, first.id, 'c');
  assert.equal(again.result.expected_total, 22_000);
  assert.deepEqual(again, first);
  // Unchanged inputs and rules give the same hash, still as a new run.
  const third = (await f.service.create(f.actor, SHIPMENT, `${KEY}-3`, 'c')).run;
  assert.equal(third.run_number, 3);
  assert.equal(third.previous_run_id, second.id);
  assert.equal(third.input_snapshot_hash, second.input_snapshot_hash);
});

test('AC-AUD-08-03 a replayed key returns its run; another shipment or a bad key is refused', async () => {
  const f = fixture();
  const first = (await f.service.create(f.actor, SHIPMENT, KEY, 'c')).run;
  const replay = await f.service.create(f.actor, SHIPMENT.toUpperCase(), KEY, 'c');
  assert.equal(replay.created, false);
  assert.deepEqual(replay.run, first);
  assert.equal(f.runs.length, 1);
  const other = f.service.create(f.actor, OTHER_SHIPMENT, KEY, 'c');
  assert.deepEqual(await status(other), [409, 'IDEMPOTENCY_CONFLICT']);
  for (const bad of [
    undefined,
    'short',
    `${'k'.repeat(15)}é`,
    'k'.repeat(129),
    'has space key 0001',
  ])
    assert.deepEqual(await status(f.service.create(f.actor, SHIPMENT, bad, 'c')), [
      400,
      'VALIDATION_ERROR',
    ]);
  // Authorization comes before the key: a role without view_contract_rates gets 403.
  const g = fixture({ perms: [PERMS[0]] });
  assert.deepEqual(await status(g.service.create(g.actor, SHIPMENT, 'bad', 'c')), [
    403,
    'FORBIDDEN',
  ]);
  assert.deepEqual(await status(g.service.read(g.actor, randomUUID(), 'c')), [403, 'FORBIDDEN']);
});

test('AC-AUD-08-04 a run that loses a concurrent insert retries once, then 409', async () => {
  const f = fixture({ collide: 1 });
  const { run } = await f.service.create(f.actor, SHIPMENT, KEY, 'c');
  assert.equal(run.run_number, 1);
  const g = fixture({ collide: 2 });
  assert.deepEqual(await status(g.service.create(g.actor, SHIPMENT, KEY, 'c')), [
    409,
    'AUDIT_RUN_CONFLICT',
  ]);
  assert.equal(g.runs.length, 0);
});

test('AC-AUD-08-05 out-of-scope, unknown and malformed ids are the same audited 404', async () => {
  for (const id of [SHIPMENT, randomUUID(), 'invalid']) {
    const f = fixture({ wh: id === SHIPMENT ? 'HCM-01' : WH_A });
    assert.deepEqual(await status(f.service.create(f.actor, id, KEY, 'c')), [
      404,
      'RESOURCE_NOT_FOUND',
    ]);
    assert.equal(f.runs.length, 0);
    assert.equal(f.audits[0].data.action, 'AUDIT_RUN_CREATE_DENIED');
  }
  const f = fixture();
  assert.deepEqual(await status(f.service.read(f.actor, 'invalid', 'c')), [
    404,
    'RESOURCE_NOT_FOUND',
  ]);
  assert.equal(f.audits[0].data.action, 'AUDIT_RUN_READ_DENIED');
});

test('AC-AUD-08-05 a used key on a malformed, unknown or out-of-scope id is the audited 404', async () => {
  for (const id of ['not-a-uuid', randomUUID(), OTHER_SHIPMENT]) {
    const f = fixture();
    await f.service.create(f.actor, SHIPMENT, KEY, 'c');
    if (id === OTHER_SHIPMENT) f.state.hide = OTHER_SHIPMENT;
    assert.deepEqual(await status(f.service.create(f.actor, id, KEY, 'c')), [
      404,
      'RESOURCE_NOT_FOUND',
    ]);
    assert.equal(f.runs.length, 1);
    const denied = f.audits.filter((a) => a.data.action === 'AUDIT_RUN_CREATE_DENIED');
    assert.equal(denied.length, 1, id);
  }
  // A malformed id is refused as not found before its key is read.
  const g = fixture();
  assert.deepEqual(await status(g.service.create(g.actor, 'not-a-uuid', 'bad', 'c')), [
    404,
    'RESOURCE_NOT_FOUND',
  ]);
  assert.equal(g.audits[0].data.action, 'AUDIT_RUN_CREATE_DENIED');
});

test('AC-AUD-08-05 the shipment is resolved before the key: 404 whatever the key', async () => {
  // Well-formed unknown, foreign/out-of-scope ids with an invalid or missing key.
  for (const [id, key] of [
    [randomUUID(), 'short'],
    [randomUUID(), undefined],
    [SHIPMENT, 'short'],
  ] as const) {
    const f = fixture({ wh: id === SHIPMENT ? 'HCM-01' : WH_A });
    assert.deepEqual(await status(f.service.create(f.actor, id, key, 'c')), [
      404,
      'RESOURCE_NOT_FOUND',
    ]);
    assert.equal(f.runs.length, 0);
    const denied = f.audits.filter((a) => a.data.action === 'AUDIT_RUN_CREATE_DENIED');
    assert.equal(denied.length, 1, `${id} ${key}`);
  }
  // An in-scope shipment with a bad key is still 400.
  const f = fixture();
  assert.deepEqual(await status(f.service.create(f.actor, SHIPMENT, 'short', 'c')), [
    400,
    'VALIDATION_ERROR',
  ]);
  assert.equal(f.audits.length, 0);
});
