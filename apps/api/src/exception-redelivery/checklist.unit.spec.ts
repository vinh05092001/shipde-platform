import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { stepInput } from './checklist-input';
import { ChecklistService } from './checklist.service';
import { rewriteRedeliveryPath } from './redelivery-body';
import { MAX_VERSION } from './redelivery-input';
import { canonicalPayload } from './redelivery.filter';

const SHOP = '11111111-1111-4111-8111-111111111111';
const CASE = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const AGENT = '44444444-4444-4444-8444-444444444444';
const W1 = '55555555-5555-4555-8555-555555555555';
const W2 = '66666666-6666-4666-8666-666666666666';
const REQ = '99999999-9999-4999-8999-999999999999';
const OTHER_CASE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PERM = 'shipment:cancel_redeliver';
const ALL = [
  'CONTACT_CARRIER',
  'CONFIRM_RECIPIENT',
  'RECORD_CARRIER_REFERENCE',
  'MONITOR_NEXT_ATTEMPT',
];

type Opts = {
  caseRow?: Record<string, unknown>;
  request?: Record<string, unknown>;
  perms?: string[];
  scopes?: string[];
};

function fixture(opts: Opts = {}) {
  let kase: any = {
    id: CASE,
    branch_id: null,
    warehouse_id: W1,
    exception_type: 'DELIVERY_FAIL',
    status: 'ASSIGNED',
    version: 3,
    shipment: { id: 'ship', current_status: 'OUT_FOR_DELIVERY', carrier_account_id: 'acct' },
    ...opts.caseRow,
  };
  let request: any = {
    id: REQ,
    merchant_id: SHOP,
    case_id: CASE,
    path: 'MANUAL_CHECKLIST',
    status: 'CHECKLIST_OPEN',
    capability_outcome: 'UNSUPPORTED',
    version: 1,
    checklist_done: [],
    carrier_reference: null,
    closed_at: null,
    created_at: new Date('2026-12-04T00:00:00Z'),
    ...opts.request,
  };
  const audits: any[] = [];
  const writes: any[] = [];
  const tx = {
    exceptionCase: {
      findFirst: async ({ where }: any) =>
        where.id === kase.id && where.merchant_id === SHOP && where.shipment?.merchant_id === SHOP
          ? structuredClone(kase)
          : null,
      updateMany: async ({ where, data }: any) => {
        if (where.version !== kase.version) return { count: 0 };
        writes.push({ case: data });
        kase = { ...kase, status: data.status, version: kase.version + 1 };
        return { count: 1 };
      },
    },
    exceptionRedeliveryRequest: {
      findFirst: async ({ where }: any) =>
        where.id === request.id &&
        where.merchant_id === request.merchant_id &&
        where.case_id === request.case_id
          ? structuredClone(request)
          : null,
      updateMany: async ({ where, data }: any) => {
        if (where.version !== request.version) return { count: 0 };
        writes.push({ request: data });
        const done = data.checklist_done?.set ?? request.checklist_done;
        request = { ...request, ...data, checklist_done: done };
        return { count: 1 };
      },
    },
    user: {
      findFirst: async ({ where }: any) =>
        where.merchant_id === SHOP
          ? { store_scopes: [], warehouse_scopes: where.id === AGENT ? (opts.scopes ?? [W1]) : [] }
          : null,
    },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'W1' },
        { id: W2, code: 'W2' },
      ],
    },
    branch: { findMany: async () => [] },
    auditLog: { create: async ({ data }: any) => void audits.push(data) },
  };
  const db = { extended: { $transaction: async (run: any) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: any) => ({
      actorSnapshot: {
        ...actor,
        merchantId: SHOP,
        role: actor.userId === OWNER ? 'OWNER' : 'OPS_CSKH',
      },
      permSet: new Set(opts.perms ?? [PERM]),
    }),
  };
  const service = new ChecklistService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, audits, writes, kase: () => kase, request: () => request };
}

const as = (userId: string) => ({ userId, merchantId: SHOP });
async function failure(promise: Promise<unknown>) {
  try {
    await promise;
    return 'ok';
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const e = (err.getResponse() as any).error;
    return `${err.getStatus()} ${e.code}${e.fields ? ` ${e.fields[0].field} ${e.fields[0].code}` : ''}`;
  }
}

test('AC-EXC-04-06: ticking steps records them and the trimmed reference; the audit omits the text', async () => {
  const f = fixture();
  const first = await f.service.tick(
    as(AGENT),
    CASE,
    REQ.toUpperCase(),
    { version: 1, step: 'CONTACT_CARRIER' },
    'c'
  );
  assert.equal(first.status, 200);
  assert.deepEqual(
    first.body.data.checklist.map((i) => i.done),
    [true, false, false, false]
  );
  assert.equal(first.body.data.version, 2);
  const body = {
    version: 2,
    step: 'RECORD_CARRIER_REFERENCE',
    carrier_reference: '  GHN-TK-123  ',
  };
  const second = await f.service.tick(as(AGENT), CASE, REQ, body, 'c');
  const data = second.body.data;
  assert.deepEqual(
    [data.version, data.carrier_reference, data.replayed, data.case_status, data.case_version],
    [3, 'GHN-TK-123', false, 'ASSIGNED', 3]
  );
  assert.deepEqual(f.request().checklist_done, ['CONTACT_CARRIER', 'RECORD_CARRIER_REFERENCE']);
  assert.deepEqual(
    f.audits.map((a) => [a.action, a.new_value.step, a.new_value.version]),
    [
      ['EXCEPTION_REDELIVERY_CHECKLIST_STEP', 'CONTACT_CARRIER', 2],
      ['EXCEPTION_REDELIVERY_CHECKLIST_STEP', 'RECORD_CARRIER_REFERENCE', 3],
    ]
  );
  assert.equal(f.audits[1].new_value.carrier_reference_recorded, true);
  assert.equal(JSON.stringify(f.audits).includes('GHN-TK-123'), false);
});

test('AC-EXC-04-07: a done step replays or conflicts; stale, carrier-command and malformed ticks refuse', async () => {
  const done = {
    checklist_done: ['RECORD_CARRIER_REFERENCE'],
    carrier_reference: 'REF-1',
    version: 2,
  };
  const f = fixture({ request: done });
  const same = { version: 1, step: 'RECORD_CARRIER_REFERENCE', carrier_reference: 'REF-1' };
  const replay = await f.service.tick(as(OWNER), CASE, REQ, same, 'c');
  assert.equal(replay.body.data.replayed, true);
  assert.equal(f.writes.length + f.audits.length, 0);
  const tick = (o: Opts, body: unknown) =>
    failure(fixture(o).service.tick(as(OWNER), CASE, REQ, body, 'c'));
  assert.equal(
    await tick({ request: done }, { ...same, carrier_reference: 'REF-2' }),
    '409 STEP_ALREADY_DONE'
  );
  assert.equal(await tick({}, { version: 4, step: 'CONTACT_CARRIER' }), '409 VERSION_CONFLICT');
  const err = await fixture()
    .service.tick(as(OWNER), CASE, REQ, { version: 4, step: 'CONTACT_CARRIER' }, 'c')
    .catch((e) => e);
  assert.equal((err.getResponse() as any).error.current_version, 1);
  const command = { path: 'CARRIER_COMMAND', status: 'PENDING_DISPATCH', capability_outcome: null };
  assert.equal(
    await tick({ request: command }, { version: 1, step: 'CONTACT_CARRIER' }),
    '409 CHECKLIST_NOT_APPLICABLE'
  );
  assert.equal(
    await tick({}, { version: 1, step: 'CALL_SOMEONE' }),
    '400 VALIDATION_ERROR step INVALID'
  );
  assert.equal(
    await tick({}, { version: 1, step: 'CONTACT_CARRIER', carrier_reference: 'X' }),
    '400 VALIDATION_ERROR carrier_reference NOT_ALLOWED'
  );
  assert.equal(
    await tick({}, { version: 1, step: 'RECORD_CARRIER_REFERENCE' }),
    '400 VALIDATION_ERROR carrier_reference REQUIRED'
  );
  for (const bad of ['   ', 'a\u0007b', 'x'.repeat(65), 7])
    assert.equal(
      await tick({}, { version: 1, step: 'RECORD_CARRIER_REFERENCE', carrier_reference: bad }),
      '400 VALIDATION_ERROR carrier_reference INVALID'
    );
  assert.throws(
    () => stepInput({ version: 1, step: 'CONTACT_CARRIER', merchant_id: SHOP }),
    (e: any) => (e.getResponse() as any).error.fields[0].code === 'UNKNOWN_FIELD'
  );
  // Validation names the field and never echoes the submitted value.
  const echo = await fixture()
    .service.tick(as(OWNER), CASE, REQ, { version: 1, step: 'SECRET-STEP' }, 'c')
    .catch((e) => e);
  assert.equal(JSON.stringify(echo.getResponse()).includes('SECRET-STEP'), false);
});

test('AC-EXC-04-08: closing a complete checklist awaits the reattempt; closing again replays', async () => {
  const f = fixture({
    request: { checklist_done: [...ALL].reverse(), carrier_reference: 'R', version: 5 },
  });
  const out = await f.service.close(as(AGENT), CASE, REQ, { version: 5, confirmed: true }, 'c');
  const data = out.body.data;
  assert.equal(out.status, 200);
  assert.deepEqual(
    [data.status, data.version, data.case_status, data.case_version, data.replayed],
    ['CHECKLIST_DONE', 6, 'REATTEMPT_REQUESTED', 4, false]
  );
  assert.equal(typeof data.closed_at, 'string');
  assert.equal(f.request().closed_by, AGENT);
  assert.deepEqual(
    f.audits.map((a) => [a.action, a.new_value.case_status]),
    [['EXCEPTION_REDELIVERY_CHECKLIST_CLOSE', 'REATTEMPT_REQUESTED']]
  );
  const again = await f.service.close(as(AGENT), CASE, REQ, { version: 5, confirmed: true }, 'c');
  assert.deepEqual([again.body.data.replayed, again.body.data.case_version], [true, 4]);
  assert.equal(f.audits.length, 1);
  // A case another module already moved to the reattempt is left as it is.
  const g = fixture({
    caseRow: { status: 'WAITING_REATTEMPT' },
    request: { checklist_done: ALL, version: 5 },
  });
  await g.service.close(as(OWNER), CASE, REQ, { version: 5, confirmed: true }, 'c');
  assert.deepEqual([g.kase().status, g.kase().version], ['WAITING_REATTEMPT', 3]);
});

test('AC-EXC-04-09: incomplete, unconfirmed, closed-case and exhausted closes refuse and write nothing', async () => {
  const full = { checklist_done: ALL, version: 5 };
  const cases: [Opts, unknown, string][] = [
    [
      { request: { checklist_done: ['CONTACT_CARRIER'], version: 2 } },
      { version: 2, confirmed: true },
      '409 CHECKLIST_INCOMPLETE',
    ],
    [{ request: full }, { version: 5 }, '400 VALIDATION_ERROR confirmed CONFIRMATION_REQUIRED'],
    [
      { request: full, caseRow: { status: 'RESCUED' } },
      { version: 5, confirmed: true },
      '409 CASE_CLOSED',
    ],
    [
      { request: full, caseRow: { version: MAX_VERSION } },
      { version: 5, confirmed: true },
      '409 CASE_VERSION_EXHAUSTED',
    ],
    [{ request: full }, { version: 4, confirmed: true }, '409 VERSION_CONFLICT'],
  ];
  for (const [opts, body, expected] of cases) {
    const f = fixture(opts);
    assert.equal(await failure(f.service.close(as(OWNER), CASE, REQ, body, 'c')), expected);
    assert.equal(f.writes.length + f.audits.length, 0);
  }
  const f = fixture({ request: { checklist_done: ['CONTACT_CARRIER'], version: 2 } });
  const err = await f.service
    .close(as(OWNER), CASE, REQ, { version: 2, confirmed: true }, 'c')
    .catch((e) => e);
  const payload = canonicalPayload(err.getResponse());
  assert.deepEqual(payload?.missing_steps, ALL.slice(1));
  assert.equal(
    canonicalPayload({
      error: { code: 'X', message: 'm', retryable: false, missing_steps: ['NOPE'] },
    }),
    null
  );
});

test('AC-EXC-04-10: unknown, foreign or other-case requests are 404; scope and permission refuse', async () => {
  const run = (o: Opts, actor: string, rid: string, id = CASE) =>
    failure(
      fixture(o).service.tick(as(actor), id, rid, { version: 1, step: 'CONTACT_CARRIER' }, 'c')
    );
  assert.equal(await run({}, OWNER, 'invalid'), '404 RESOURCE_NOT_FOUND');
  assert.equal(await run({}, OWNER, OTHER_CASE), '404 RESOURCE_NOT_FOUND');
  assert.equal(
    await run({ request: { case_id: OTHER_CASE } }, OWNER, REQ),
    '404 RESOURCE_NOT_FOUND'
  );
  assert.equal(await run({ request: { merchant_id: W2 } }, OWNER, REQ), '404 RESOURCE_NOT_FOUND');
  assert.equal(await run({}, OWNER, REQ, OTHER_CASE), '404 RESOURCE_NOT_FOUND');
  assert.equal(await run({ scopes: [W2] }, AGENT, REQ), '404 RESOURCE_NOT_FOUND');
  assert.equal(
    await run({ perms: ['shipment:track_exceptions'] }, OWNER, REQ),
    '403 FORBIDDEN_PERMISSION_REQUIRED'
  );
  assert.equal(
    rewriteRedeliveryPath(`/api/v1/exceptions/${CASE}/redelivery/%FF/checklist`),
    `/api/v1/exceptions/${CASE}/redelivery/invalid/checklist`
  );
  assert.equal(
    rewriteRedeliveryPath('http://h/api/v1/exceptions/%FF/redelivery/%FE/close?x=1'),
    'http://h/api/v1/exceptions/invalid/redelivery/invalid/close?x=1'
  );
  const ok = `/api/v1/exceptions/${CASE}/redelivery/${REQ}/close`;
  assert.equal(rewriteRedeliveryPath(ok), ok);
});
