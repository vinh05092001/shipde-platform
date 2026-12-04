import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { vnd } from './case-view';
import { FindingCasesService } from './finding-cases.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const SHIPMENT = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const PERM = 'reconciliation:run_review_audit';
const DAY = 24 * 3600 * 1000;

type Options = {
  wh?: string | null;
  permissions?: string[];
  /** The ACCOUNTANT's warehouse grants (default WH_A only). */
  warehouses?: string[];
  amount?: bigint;
  session?: Record<string, unknown>;
  existing?: boolean;
  /** Inserts that lose the unique race; `hideWinner` keeps the winner out of every snapshot. */
  races?: number;
  hideWinner?: boolean;
};

type CaseState = { id: string; suspected_vnd: bigint };

/** One shop: an ACCOUNTANT granted WH_A only (every branch) and one finding stored at `wh`. */
function fixture(o: Options = {}) {
  const audits: unknown[] = [];
  const created: unknown[] = [];
  const lookups: string[] = [];
  let races = o.races ?? 0;
  let stored: CaseState | null = o.existing ? { id: 'case-1', suspected_vnd: 125000n } : null;
  const finding = {
    id: FINDING,
    type: 'D1_WEIGHT',
    status: 'OPEN',
    tracking_code: 'GHN123',
    shipment_id: SHIPMENT,
    amount: o.amount ?? 125000n,
    branch_id: null,
    warehouse_id: o.wh === undefined ? WH_A : o.wh,
  };
  const user = {
    role: 'ACCOUNTANT',
    custom_role_id: null,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: o.warehouses ?? [WH_A],
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({ where }: { where: { OR: Array<Record<string, { in: string[] }>> } }) =>
    rows.filter((r) =>
      where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code))
    );
  const caseRow = () =>
    stored && {
      // FEAT-CAS-02 columns as Prisma returns them before any level is recorded.
      verified_vnd: null,
      accepted_vnd: null,
      received_vnd: null,
      ...stored,
      discrepancy_id: FINDING,
      status: 'SUSPECTED',
      opened_by: USER,
      opened_at: new Date(0),
    };
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: new Date(Date.now() + DAY),
        last_active_at: new Date(),
        ...o.session,
      }),
    },
    user: {
      findFirst: async ({ where }: { where: { merchant_id?: string } }) =>
        where.merchant_id === SHOP ? user : null,
    },
    warehouse: { findMany },
    branch: { findMany },
    discrepancy: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        lookups.push(where.id);
        return where.id === FINDING && where.merchant_id === SHOP ? finding : null;
      },
    },
    findingCase: {
      findFirst: async () => caseRow(),
      create: async ({ data }: { data: { suspected_vnd: bigint } }) => {
        if (races > 0) {
          races -= 1;
          if (!o.hideWinner) stored = { id: 'case-1', suspected_vnd: 1n };
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'x',
          });
        }
        created.push(data);
        stored = { id: 'case-2', suspected_vnd: data.suspected_vnd };
        return caseRow();
      },
    },
    auditLog: { create: async (args: unknown) => void audits.push(args) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const locks: unknown[] = [];
  const rbac = {
    lockAndAuthorizeActor: async (...args: unknown[]) => void locks.push(args),
    getActorPermissions: async () => o.permissions ?? [PERM],
  };
  const service = new FindingCasesService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, audits, created, lookups, locks };
}

async function failure(run: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: Record<string, unknown> };
    return { status: err.getStatus(), ...body.error };
  }
  return assert.fail('expected a refusal');
}

test('AC-CAS-01-01 opening a finding creates its SUSPECTED case with an ids-only audit row', async () => {
  const f = fixture();
  const { created, view } = await f.service.open(f.actor, FINDING.toUpperCase());
  assert.equal(created, true);
  assert.equal(f.locks.length, 1, 'the write locks the actor rows first');
  assert.equal(view.status, 'SUSPECTED');
  assert.equal(view.suspected_vnd, 125000);
  assert.deepEqual(
    [view.verified_vnd, view.accepted_vnd, view.received_vnd],
    [null, null, null],
    'FEAT-CAS-02: an open case has no other money level yet'
  );
  assert.equal(view.finding_id, FINDING);
  assert.deepEqual(view.finding, {
    type: 'D1_WEIGHT',
    status: 'OPEN',
    tracking_code: 'GHN123',
    shipment_id: SHIPMENT,
  });
  assert.deepEqual(f.audits, [
    {
      data: {
        merchant_id: SHOP,
        user_id: USER,
        actor: USER,
        action: 'finding_case.opened',
        entity_type: 'finding_case',
        entity_id: 'case-2',
        new_value: { finding_id: FINDING, status: 'SUSPECTED' },
      },
    },
  ]);
});

test('AC-CAS-01-02 a second open returns the existing case and writes nothing', async () => {
  const f = fixture({ existing: true });
  const { created, view } = await f.service.open(f.actor, FINDING);
  assert.equal(created, false);
  assert.equal(view.id, 'case-1');
  assert.equal(f.created.length + f.audits.length, 0);
});

test('AC-CAS-01-02 a lost unique race is retried once; a second loss is a retryable 409', async () => {
  const once = fixture({ races: 1 });
  const { created, view } = await once.service.open(once.actor, FINDING);
  assert.deepEqual([created, view.id, once.audits.length], [false, 'case-1', 0]);
  const twice = fixture({ races: 2, hideWinner: true });
  const err = await failure(twice.service.open(twice.actor, FINDING));
  assert.deepEqual([err.status, err.code, err.retryable], [409, 'CONFLICT', true]);
  assert.equal(twice.audits.length, 0);
});

test('AC-CAS-01-03 the case is read back; a finding without a case is CASE_NOT_OPENED', async () => {
  const f = fixture({ existing: true });
  const view = await f.service.read(f.actor, FINDING);
  assert.deepEqual([view.id, view.suspected_vnd], ['case-1', 125000]);
  assert.equal(f.locks.length, 0, 'the read takes no row lock');
  const none = fixture();
  const err = await failure(none.service.read(none.actor, FINDING));
  assert.deepEqual([err.status, err.code], [404, 'CASE_NOT_OPENED']);
});

test('AC-CAS-01-04 out-of-scope, unknown and malformed findings are the same 404', async () => {
  const cases: Array<[Options, string]> = [
    [{ wh: WH_B }, FINDING],
    [{ wh: null }, FINDING],
    [{}, WH_B],
    [{}, 'invalid'],
  ];
  for (const [o, id] of cases) {
    for (const op of ['open', 'read'] as const) {
      const f = fixture(o);
      const err = await failure(f.service[op](f.actor, id));
      assert.deepEqual([err.status, err.code], [404, 'RESOURCE_NOT_FOUND'], `${op} ${id}`);
      assert.equal(f.created.length + f.audits.length, 0);
    }
  }
});

test('AC-CAS-01-04 search:tenant_wide widens the read but never the open', async () => {
  const permissions = [PERM, 'search:tenant_wide'];
  const reader = fixture({ wh: WH_B, permissions, existing: true });
  assert.equal((await reader.service.read(reader.actor, FINDING)).id, 'case-1');
  const opener = fixture({ wh: WH_B, permissions });
  assert.equal((await failure(opener.service.open(opener.actor, FINDING))).status, 404);
  assert.equal(opener.created.length, 0);
});

test('AC-CAS-01-04 a finding naming neither origin opens only for a tenant-wide reader of every scope', async () => {
  const everywhere = { wh: null, warehouses: ['*'] };
  for (const existing of [true, false]) {
    const f = fixture({ ...everywhere, existing });
    for (const op of ['open', 'read'] as const) {
      const err = await failure(f.service[op](f.actor, FINDING));
      assert.deepEqual([err.status, err.code], [404, 'RESOURCE_NOT_FOUND'], `${op} ${existing}`);
    }
    assert.equal(f.created.length + f.audits.length, 0);
  }
  const permissions = [PERM, 'search:tenant_wide'];
  const narrow = fixture({ wh: null, permissions });
  assert.equal((await failure(narrow.service.open(narrow.actor, FINDING))).status, 404);
  const full = fixture({ ...everywhere, permissions });
  assert.equal((await full.service.open(full.actor, FINDING)).created, true);
  const reopen = fixture({ ...everywhere, permissions, existing: true });
  assert.equal((await reopen.service.open(reopen.actor, FINDING)).view.id, 'case-1');
});

test('AC-CAS-01-05 no permission is 403 before the finding is looked up', async () => {
  for (const op of ['open', 'read'] as const) {
    const f = fixture({ permissions: ['order:view'] });
    assert.equal((await failure(f.service[op](f.actor, FINDING))).status, 403);
    assert.deepEqual(f.lookups, []);
  }
});

test('AC-CAS-01-05 a revoked, expired or inactive session is 401 SESSION_INVALID with LOGIN', async () => {
  for (const session of [
    { status: 'REVOKED' },
    { is_revoked: true },
    { expires_at: new Date(Date.now() - 1000) },
    { last_active_at: new Date(Date.now() - 31 * DAY) },
  ]) {
    for (const op of ['open', 'read'] as const) {
      const f = fixture({ session });
      const err = await failure(f.service[op](f.actor, FINDING));
      assert.deepEqual([err.status, err.code, err.next_action], [401, 'SESSION_INVALID', 'LOGIN']);
      assert.deepEqual(f.lookups, []);
    }
  }
});

test('AC-CAS-01-06 an amount outside 0..MAX_SAFE_INTEGER fails closed before any write', async () => {
  for (const amount of [-1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) {
    const f = fixture({ amount });
    const err = await failure(f.service.open(f.actor, FINDING));
    assert.deepEqual([err.status, err.retryable], [500, false]);
    assert.equal(f.created.length + f.audits.length, 0);
  }
  const max = fixture({ amount: BigInt(Number.MAX_SAFE_INTEGER) });
  assert.equal((await max.service.open(max.actor, FINDING)).view.suspected_vnd, 2 ** 53 - 1);
});

test('AC-CAS-01-06 a missing money column fails closed instead of answering NaN', () => {
  assert.throws(
    () => vnd(undefined as never),
    (err: unknown) => err instanceof CanonicalApiException && err.getStatus() === 500
  );
});
