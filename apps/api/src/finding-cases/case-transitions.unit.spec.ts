import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { type CaseState, isManualEdge, transitionInput } from './case-transitions';
import { FindingCasesService } from './finding-cases.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const SHIPMENT = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const BOTH = ['reconciliation:run_review_audit', 'claim:verify_submit'];
const DAY = 24 * 3600 * 1000;

type Options = { status?: CaseState | null; wh?: string; permissions?: string[]; lost?: boolean };

/** One shop: an ACCOUNTANT granted WH_A only, and one finding at `wh` whose case is `status`. */
function fixture(o: Options = {}) {
  const audits: Array<{ data: Record<string, unknown> }> = [];
  const updates: unknown[] = [];
  const locks: unknown[] = [];
  let status: CaseState | null = o.status === undefined ? 'SUBMITTED' : o.status;
  const finding = {
    id: FINDING,
    type: 'D1_WEIGHT',
    status: 'OPEN',
    tracking_code: 'GHN123',
    shipment_id: SHIPMENT,
    amount: 125000n,
    branch_id: null,
    warehouse_id: o.wh ?? WH_A,
  };
  const user = {
    role: 'ACCOUNTANT',
    custom_role_id: null,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({ where }: { where: { OR: Array<Record<string, { in: string[] }>> } }) =>
    rows.filter((r) =>
      where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code))
    );
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: new Date(Date.now() + DAY),
        last_active_at: new Date(),
      }),
    },
    user: { findFirst: async () => user },
    warehouse: { findMany },
    branch: { findMany },
    discrepancy: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === FINDING && where.merchant_id === SHOP ? finding : null,
    },
    findingCase: {
      findFirst: async () =>
        status && {
          id: 'case-1',
          discrepancy_id: FINDING,
          status,
          suspected_vnd: 125000n,
          // FEAT-CAS-02 columns as Prisma returns them before any level is recorded.
          verified_vnd: null,
          accepted_vnd: null,
          received_vnd: null,
          opened_by: USER,
          opened_at: new Date(0),
        },
      updateMany: async (args: { where: { status: string }; data: { status: CaseState } }) => {
        updates.push(args);
        // `lost`: another decision committed between the read and this conditional update.
        if (o.lost || args.where.status !== status) return { count: 0 };
        status = args.data.status;
        return { count: 1 };
      },
    },
    auditLog: { create: async (args: { data: Record<string, unknown> }) => void audits.push(args) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async (...args: unknown[]) => void locks.push(args),
    getActorPermissions: async () => o.permissions ?? BOTH,
  };
  const service = new FindingCasesService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, audits, updates, locks, state: () => status };
}

async function failure(run: Promise<unknown> | (() => unknown)): Promise<Record<string, unknown>> {
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: Record<string, unknown> };
    return { status: err.getStatus(), ...body.error };
  }
  return assert.fail('expected a refusal');
}

test('AC-CAS-03-01 a carrier outcome moves the case and writes one ids-only audit row', async () => {
  for (const to of [
    'CARRIER_ACCEPTED_FULL',
    'CARRIER_ACCEPTED_PARTIAL',
    'CARRIER_REJECTED',
  ] as const) {
    const f = fixture();
    const view = await f.service.transition(f.actor, FINDING, 'SUBMITTED', to);
    assert.equal(view.status, to);
    assert.equal(f.state(), to);
    assert.equal(f.locks.length, 1, 'the write locks the actor rows first');
    assert.equal(f.audits.length, 1);
    assert.equal(f.audits[0].data.action, 'finding_case.transitioned');
    assert.deepEqual(f.audits[0].data.old_value, { finding_id: FINDING, status: 'SUBMITTED' });
    assert.deepEqual(f.audits[0].data.new_value, { finding_id: FINDING, status: to });
  }
});

test('AC-CAS-03-02 supplement, unpaid and unrecovered close follow the decided edges', () => {
  const allowed: Array<[CaseState, CaseState]> = [
    ['CARRIER_ACCEPTED_PARTIAL', 'SUPPLEMENTING'],
    ['CARRIER_REJECTED', 'SUPPLEMENTING'],
    ['SUPPLEMENTING', 'SUBMITTED'],
    ['CARRIER_ACCEPTED_FULL', 'ACCEPTED_UNPAID'],
    ['CARRIER_ACCEPTED_PARTIAL', 'ACCEPTED_UNPAID'],
    ['CARRIER_REJECTED', 'CLOSED_UNRECOVERED'],
    ['SUSPECTED', 'DISMISSED'],
    ['READY_TO_SUBMIT', 'SUBMITTED'],
  ];
  for (const [from, to] of allowed) assert.ok(isManualEdge(from, to), `${from} -> ${to}`);
  const refused: Array<[CaseState, CaseState]> = [
    ['ACCEPTED_UNPAID', 'RECOVERED_FULL'],
    ['ACCEPTED_UNPAID', 'PARTIALLY_RECOVERED'],
    ['RECOVERED_FULL', 'CLOSED_RECOVERED'],
    ['SUSPECTED', 'SUBMITTED'],
    ['CARRIER_ACCEPTED_FULL', 'SUPPLEMENTING'],
    ['DISMISSED', 'SUSPECTED'],
    ['SUBMITTED', 'SUBMITTED'],
  ];
  for (const [from, to] of refused) assert.ok(!isManualEdge(from, to), `${from} -> ${to}`);
});

test('AC-CAS-03-03 a stale, illegal or lost decision is 409 and writes nothing', async () => {
  const stale = fixture({ status: 'CARRIER_REJECTED' });
  const s = await failure(
    stale.service.transition(stale.actor, FINDING, 'SUBMITTED', 'CARRIER_ACCEPTED_FULL')
  );
  assert.deepEqual([s.status, s.code, s.retryable], [409, 'CASE_STATE_CHANGED', false]);
  assert.equal(stale.updates.length, 0);
  const illegal = fixture({ status: 'ACCEPTED_UNPAID' });
  const i = await failure(
    illegal.service.transition(illegal.actor, FINDING, 'ACCEPTED_UNPAID', 'RECOVERED_FULL')
  );
  assert.deepEqual([i.status, i.code], [409, 'TRANSITION_NOT_ALLOWED']);
  const lost = fixture({ lost: true });
  const l = await failure(
    lost.service.transition(lost.actor, FINDING, 'SUBMITTED', 'CARRIER_REJECTED')
  );
  assert.deepEqual([l.status, l.code], [409, 'CASE_STATE_CHANGED']);
  for (const f of [stale, illegal, lost]) assert.equal(f.audits.length, 0);
});

test('AC-CAS-03-04 a repeated decision returns the case and writes nothing', async () => {
  const f = fixture({ status: 'ACCEPTED_UNPAID' });
  const view = await f.service.transition(
    f.actor,
    FINDING,
    'CARRIER_ACCEPTED_FULL',
    'ACCEPTED_UNPAID'
  );
  assert.equal(view.status, 'ACCEPTED_UNPAID');
  assert.equal(f.updates.length, 0);
  assert.equal(f.audits.length, 0);
});

test('AC-CAS-03-05 permission, scope and an unopened finding are refused before any write', async () => {
  const noClaim = fixture({ permissions: ['reconciliation:run_review_audit'] });
  const p = await failure(
    noClaim.service.transition(noClaim.actor, FINDING, 'SUBMITTED', 'CARRIER_REJECTED')
  );
  assert.deepEqual([p.status, p.code], [403, 'FORBIDDEN']);
  const hidden = fixture({ wh: WH_B });
  const h = await failure(
    hidden.service.transition(hidden.actor, FINDING, 'SUBMITTED', 'CARRIER_REJECTED')
  );
  assert.deepEqual([h.status, h.code], [404, 'RESOURCE_NOT_FOUND']);
  const unopened = fixture({ status: null });
  const u = await failure(
    unopened.service.transition(unopened.actor, FINDING, 'SUBMITTED', 'CARRIER_REJECTED')
  );
  assert.deepEqual([u.status, u.code], [404, 'CASE_NOT_OPENED']);
  const unknown = fixture();
  const n = await failure(
    unknown.service.transition(unknown.actor, 'invalid', 'SUBMITTED', 'CARRIER_REJECTED')
  );
  assert.deepEqual([n.status, n.code], [404, 'RESOURCE_NOT_FOUND']);
  for (const f of [noClaim, hidden, unopened, unknown]) {
    assert.equal(f.updates.length, 0);
    assert.equal(f.audits.length, 0);
  }
});

test('AC-CAS-03-06 the body is exactly { from, to } with known states; values are not echoed', async () => {
  assert.deepEqual(transitionInput({ from: 'SUBMITTED', to: 'CARRIER_REJECTED' }), {
    from: 'SUBMITTED',
    to: 'CARRIER_REJECTED',
  });
  for (const body of [
    undefined,
    null,
    [],
    'SUBMITTED',
    {},
    { from: 'SUBMITTED' },
    { from: 'SUBMITTED', to: 'carrier_rejected' },
    { from: 'SUBMITTED', to: 7 },
    { from: 'SUBMITTED', to: 'CARRIER_REJECTED', note: '0912345678' },
    Object.assign(Object.create({ from: 'SUBMITTED', to: 'CARRIER_REJECTED' }), {}),
  ]) {
    const e = await failure(() => transitionInput(body));
    assert.deepEqual([e.status, e.code], [400, 'VALIDATION_ERROR']);
    assert.ok(!JSON.stringify(e).includes('0912345678'));
  }
});
