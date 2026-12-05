import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { CasePeriodsService } from './case-periods.service';
import { nextMonth, vnMonth } from './case-periods';
import { FindingCasesService } from './finding-cases.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const CASE = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const PERM = 'reconciliation:run_review_audit';
const DAY = 24 * 3600 * 1000;
/** Opened 40 days ago, so the month after its origin is at most the current month. */
const OPENED = new Date(Date.now() - 40 * DAY);
const ORIGIN = vnMonth(OPENED);
const NEXT = nextMonth(ORIGIN);

type Options = {
  wh?: string | null;
  permissions?: string[];
  status?: string;
  noCase?: boolean;
  linked?: string[];
  /** Inserts that lose the unique race; `hideWinner` keeps the winner out of every snapshot. */
  races?: number;
  hideWinner?: boolean;
};

type Link = { period: string; carried_by: string; carried_at: Date };

/** One shop: an ACCOUNTANT granted WH_A only, one finding stored at `wh` and its case. */
function fixture(o: Options = {}) {
  const audits: unknown[] = [];
  const created: unknown[] = [];
  const caseWrites: unknown[] = [];
  const lookups: string[] = [];
  let races = o.races ?? 0;
  const links: Link[] = (o.linked ?? []).map((period) => ({
    period,
    carried_by: USER,
    carried_at: new Date(0),
  }));
  const finding = {
    id: FINDING,
    type: 'D1_WEIGHT',
    status: 'OPEN',
    tracking_code: 'GHN123',
    shipment_id: CASE,
    amount: 125000n,
    branch_id: null,
    warehouse_id: o.wh === undefined ? WH_A : o.wh,
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({ where }: { where: { OR: Array<Record<string, { in: string[] }>> } }) =>
    rows.filter((r) =>
      where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code))
    );
  const user = { role: 'ACCOUNTANT', custom_role_id: null, status: 'active' };
  const scoped = { ...user, store_scopes: ['*'], warehouse_scopes: [WH_A] };
  const caseRow = { id: CASE, discrepancy_id: FINDING, opened_at: OPENED, status: o.status };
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
    user: {
      findFirst: async ({ where }: { where: { merchant_id?: string } }) =>
        where.merchant_id === SHOP ? scoped : null,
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
      findFirst: async () => (o.noCase ? null : caseRow),
      update: async (args: unknown) => void caseWrites.push(args),
      updateMany: async (args: unknown) => void caseWrites.push(args),
    },
    findingCasePeriod: {
      findFirst: async ({ where }: { where: { period: string } }) =>
        links.find((l) => l.period === where.period) ?? null,
      findMany: async () => [...links].sort((a, b) => a.period.localeCompare(b.period)),
      create: async ({ data }: { data: { period: string; carried_by: string } }) => {
        if (races > 0) {
          races -= 1;
          if (!o.hideWinner) links.push({ ...data, carried_at: new Date(0) });
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'x',
          });
        }
        created.push(data);
        links.push({ ...data, carried_at: new Date(1) });
        return { period: data.period };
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
  const cases = new FindingCasesService(db as never, rbac as never);
  const service = new CasePeriodsService(db as never, rbac as never, cases);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  const writes = () => created.length + audits.length + caseWrites.length;
  return { service, actor, audits, created, caseWrites, lookups, locks, writes };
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

test('AC-CAS-04-01 carrying a case links the period with an ids-only audit row', async () => {
  const f = fixture({ linked: [] });
  const { created, view } = await f.service.carry(f.actor, FINDING.toUpperCase(), NEXT);
  assert.equal(created, true);
  assert.equal(f.locks.length, 1, 'the write locks the actor rows first');
  assert.deepEqual(view, {
    case_id: CASE,
    finding_id: FINDING,
    origin_period: ORIGIN,
    periods: [{ period: NEXT, carried_by: USER, carried_at: new Date(1).toISOString() }],
  });
  assert.deepEqual(f.created, [
    { merchant_id: SHOP, case_id: CASE, period: NEXT, carried_by: USER },
  ]);
  assert.deepEqual(f.audits, [
    {
      data: {
        merchant_id: SHOP,
        user_id: USER,
        actor: USER,
        action: 'finding_case.carried_forward',
        entity_type: 'finding_case',
        entity_id: CASE,
        new_value: { finding_id: FINDING, period: NEXT },
      },
    },
  ]);
});

test('AC-CAS-04-02 carry-forward works in every case state and never writes the case', async () => {
  for (const status of ['SUSPECTED', 'SUBMITTED', 'CLOSED_RECOVERED', 'CLOSED_UNRECOVERED']) {
    const f = fixture({ status });
    assert.equal((await f.service.carry(f.actor, FINDING, NEXT)).created, true, status);
    assert.deepEqual(f.caseWrites, [], `${status}: the case row is not touched`);
  }
});

test('AC-CAS-04-03 a repeat carry returns 200 data and writes nothing; periods list oldest first', async () => {
  const f = fixture({ linked: ['2099-01', NEXT] });
  const { created, view } = await f.service.carry(f.actor, FINDING, NEXT);
  assert.equal(created, false);
  assert.equal(f.writes(), 0);
  assert.deepEqual(
    view.periods.map((p) => p.period),
    [NEXT, '2099-01']
  );
  const read = fixture({ linked: [NEXT] });
  const listed = await read.service.list(read.actor, FINDING);
  assert.deepEqual([listed.origin_period, listed.periods.length], [ORIGIN, 1]);
  assert.equal(read.locks.length, 0, 'the read takes no row lock');
});

test('AC-CAS-04-03 a lost unique race is retried once; a second loss is a retryable 409', async () => {
  const once = fixture({ races: 1 });
  const { created, view } = await once.service.carry(once.actor, FINDING, NEXT);
  assert.deepEqual([created, view.periods.length, once.audits.length], [false, 1, 0]);
  const twice = fixture({ races: 2, hideWinner: true });
  const err = await failure(twice.service.carry(twice.actor, FINDING, NEXT));
  assert.deepEqual([err.status, err.code, err.retryable], [409, 'CONFLICT', true]);
  assert.equal(twice.audits.length, 0);
});

test('AC-CAS-04-04 a malformed, earlier or too distant period is 400 and writes nothing', async () => {
  const far = nextMonth(nextMonth(vnMonth(new Date())));
  const cases: Array<[unknown, string]> = [
    ['2026-13', 'INVALID_FORMAT'],
    ['2026-1', 'INVALID_FORMAT'],
    ['2026-012', 'INVALID_FORMAT'],
    ['invalid', 'INVALID_FORMAT'],
    [['2026-12'], 'INVALID_FORMAT'],
    [ORIGIN, 'NOT_AFTER_ORIGIN'],
    ['2000-01', 'NOT_AFTER_ORIGIN'],
    [far, 'TOO_FAR_AHEAD'],
  ];
  for (const [period, code] of cases) {
    const f = fixture();
    const err = await failure(f.service.carry(f.actor, FINDING, period));
    assert.equal(err.status, 400, String(period));
    const fields = err.fields as Array<{ field: string; code: string }>;
    assert.deepEqual(
      fields.map((x) => [x.field, x.code]),
      [['period', code]]
    );
    assert.equal(f.writes(), 0);
  }
  const current = fixture();
  const next = nextMonth(vnMonth(new Date()));
  assert.equal((await current.service.carry(current.actor, FINDING, next)).created, true);
});

test('AC-CAS-04-05 out-of-scope, unknown and malformed findings are the same 404', async () => {
  const cases: Array<[Options, string]> = [
    [{ wh: WH_B }, FINDING],
    [{}, WH_B],
    [{}, 'invalid'],
  ];
  for (const [o, id] of cases) {
    const carry = fixture(o);
    const err = await failure(carry.service.carry(carry.actor, id, NEXT));
    assert.deepEqual([err.status, err.code], [404, 'RESOURCE_NOT_FOUND'], id);
    assert.equal(carry.writes(), 0);
    const list = fixture(o);
    assert.equal((await failure(list.service.list(list.actor, id))).status, 404);
  }
  const permissions = [PERM, 'search:tenant_wide'];
  const reader = fixture({ wh: WH_B, permissions });
  assert.equal((await reader.service.list(reader.actor, FINDING)).case_id, CASE);
  const writer = fixture({ wh: WH_B, permissions });
  assert.equal((await failure(writer.service.carry(writer.actor, FINDING, NEXT))).status, 404);
  assert.equal(writer.writes(), 0);
  for (const op of ['carry', 'list'] as const) {
    const f = fixture({ noCase: true });
    const err = await failure(
      op === 'carry' ? f.service.carry(f.actor, FINDING, NEXT) : f.service.list(f.actor, FINDING)
    );
    assert.deepEqual([err.status, err.code], [404, 'CASE_NOT_OPENED'], op);
  }
});

test('AC-CAS-04-06 no permission is 403 before the period or the finding is looked at', async () => {
  for (const period of [NEXT, 'invalid']) {
    const f = fixture({ permissions: ['order:view'] });
    assert.equal((await failure(f.service.carry(f.actor, FINDING, period))).status, 403);
    assert.deepEqual(f.lookups, []);
  }
  const f = fixture({ permissions: ['order:view'] });
  assert.equal((await failure(f.service.list(f.actor, FINDING))).status, 403);
});

test('AC-CAS-04-04 periods are Vietnam calendar months', () => {
  assert.equal(vnMonth(new Date('2026-11-30T16:59:59.999Z')), '2026-11');
  assert.equal(vnMonth(new Date('2026-11-30T17:00:00.000Z')), '2026-12');
  assert.equal(nextMonth('2026-12'), '2027-01');
  assert.equal(nextMonth('2026-09'), '2026-10');
});
