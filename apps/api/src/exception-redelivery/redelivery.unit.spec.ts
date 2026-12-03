import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { CapabilityDecision } from '../carrier-capabilities/capability-check';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { parseRedeliveryBody, rewriteRedeliveryPath } from './redelivery-body';
import { canonicalPayload } from './redelivery.filter';
import { MAX_VERSION, keyHash, redeliveryInput } from './redelivery-input';
import { MANUAL_CHECKLIST, caseWritable } from './redelivery-rules';
import { RedeliveryService } from './redelivery.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const CASE = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const AGENT = '44444444-4444-4444-8444-444444444444';
const W1 = '55555555-5555-4555-8555-555555555555';
const W2 = '66666666-6666-4666-8666-666666666666';
const ACCOUNT = '77777777-7777-4777-8777-777777777777';
const SHIPMENT = '88888888-8888-4888-8888-888888888888';
const PERM = 'shipment:cancel_redeliver';
const KEY = 'redeliver-key-0001';

type Opts = {
  caseRow?: Record<string, unknown>;
  decision?: CapabilityDecision;
  perms?: string[];
  scopes?: string[];
  account?: boolean;
  raceOnce?: boolean;
};

function fixture(opts: Opts = {}) {
  let row: any = {
    id: CASE,
    branch_id: null,
    warehouse_id: W1,
    exception_type: 'DELIVERY_FAIL',
    status: 'ASSIGNED',
    version: 3,
    shipment: { id: SHIPMENT, current_status: 'OUT_FOR_DELIVERY', carrier_account_id: ACCOUNT },
    ...opts.caseRow,
  };
  const requests: any[] = [];
  const audits: any[] = [];
  const checks: any[] = [];
  let race = opts.raceOnce ?? false;
  const tx = {
    exceptionCase: {
      findFirst: async ({ where }: any) =>
        where.id === row.id && where.merchant_id === SHOP && where.shipment?.merchant_id === SHOP
          ? structuredClone(row)
          : null,
      updateMany: async ({ where, data }: any) => {
        if (where.version !== row.version) return { count: 0 };
        row = { ...row, status: data.status, version: row.version + 1 };
        return { count: 1 };
      },
    },
    exceptionRedeliveryRequest: {
      findFirst: async ({ where }: any) =>
        requests.find(
          (r) =>
            r.merchant_id === where.merchant_id &&
            r.case_id === where.case_id &&
            (where.idempotency_key_hash === undefined ||
              r.idempotency_key_hash === where.idempotency_key_hash) &&
            (where.status === undefined || where.status.in.includes(r.status))
        ) ?? null,
      create: async ({ data }: any) => {
        if (race) {
          // Another request for this case committed first (the partial unique index).
          race = false;
          requests.push({
            ...data,
            idempotency_key_hash: 'another-key',
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            created_at: new Date(),
          });
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        const id = '99999999-9999-4999-8999-999999999999';
        return requests[requests.push({ ...data, id, created_at: new Date() }) - 1];
      },
    },
    carrierAccount: {
      findFirst: async ({ where }: any) =>
        opts.account === false || where.merchant_id !== SHOP ? null : { id: where.id },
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
  const registry = {
    check: async (_tx: unknown, input: unknown) => {
      checks.push(input);
      return opts.decision ?? { allowed: false, outcome: 'PARTNER_CONFIRMATION_REQUIRED' };
    },
  };
  const service = new RedeliveryService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService,
    registry as unknown as CapabilityRegistry
  );
  return { service, requests, audits, checks, current: () => row };
}

const as = (userId: string) => ({ userId, merchantId: SHOP });
const BODY = { version: 3, confirmed: true };
async function failure(promise: Promise<unknown>) {
  try {
    await promise;
    return 'ok';
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const e = (err.getResponse() as any).error;
    return `${err.getStatus()} ${e.code}${e.fields ? ` ${e.fields[0].code}` : ''}`;
  }
}

test('AC-EXC-04-01: a verified capability records one carrier command; the case awaits reattempt', async () => {
  const f = fixture({ decision: { allowed: true } });
  const out = await f.service.request(as(OWNER), CASE.toUpperCase(), BODY, KEY, 'c');
  assert.equal(out.status, 201);
  const data = out.body.data;
  assert.deepEqual(
    [
      data.path,
      data.status,
      data.capability_outcome,
      data.checklist,
      data.case_status,
      data.case_version,
      data.replayed,
    ],
    ['CARRIER_COMMAND', 'PENDING_DISPATCH', null, [], 'REATTEMPT_REQUESTED', 4, false]
  );
  assert.deepEqual(f.checks, [
    { merchant_id: SHOP, account_id: ACCOUNT, capability: 'REDELIVERY' },
  ]);
  assert.equal(f.requests[0].idempotency_key_hash, keyHash(KEY));
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['EXCEPTION_REDELIVERY_REQUEST']
  );
  const audit = JSON.stringify(f.audits[0]);
  assert.equal(audit.includes(KEY) || audit.includes('"c"'), false);
});

test('AC-EXC-04-02: a refused capability opens the manual checklist and leaves the case', async () => {
  const f = fixture();
  const out = await f.service.request(as(AGENT), CASE, BODY, KEY, 'c');
  const data = out.body.data;
  assert.equal(out.status, 201);
  assert.deepEqual(
    [data.path, data.status, data.capability_outcome, data.case_status, data.case_version],
    ['MANUAL_CHECKLIST', 'CHECKLIST_OPEN', 'PARTNER_CONFIRMATION_REQUIRED', 'ASSIGNED', 3]
  );
  assert.deepEqual(
    data.checklist.map((i) => i.code),
    MANUAL_CHECKLIST.map((i) => i.code)
  );
  assert.equal(f.current().version, 3);
  // An account without an environment (or of another shop) never reaches the registry.
  const g = fixture({ account: false, decision: { allowed: true } });
  const manual = await g.service.request(as(OWNER), CASE, BODY, KEY, 'c');
  assert.equal(manual.body.data.capability_outcome, 'UNSUPPORTED');
  assert.equal(g.checks.length, 0);
});

test('AC-EXC-04-03: the same key replays; another body under it conflicts; a new key finds it open', async () => {
  const f = fixture({ decision: { allowed: true } });
  const first = await f.service.request(as(OWNER), CASE, BODY, KEY, 'c');
  const again = await f.service.request(as(OWNER), CASE, BODY, KEY, 'c');
  assert.equal(again.status, 200);
  assert.equal(again.body.data.id, first.body.data.id);
  assert.equal(again.body.data.replayed, true);
  assert.equal(f.requests.length, 1);
  assert.equal(f.audits.length, 1);
  assert.equal(
    await failure(f.service.request(as(OWNER), CASE, { version: 4, confirmed: true }, KEY, 'c')),
    '409 IDEMPOTENCY_CONFLICT'
  );
  assert.equal(
    await failure(
      f.service.request(as(OWNER), CASE, { version: 4, confirmed: true }, `${KEY}-2`, 'c')
    ),
    '409 REDELIVERY_ALREADY_OPEN'
  );
  // A concurrent request that committed first is reported on the retried snapshot.
  const r = fixture({ raceOnce: true });
  const err = await r.service.request(as(OWNER), CASE, BODY, KEY, 'c').catch((e) => e);
  assert.equal((err.getResponse() as any).error.code, 'REDELIVERY_ALREADY_OPEN');
  assert.equal((err.getResponse() as any).error.request_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
});

test('AC-EXC-04-04: state checks refuse and change nothing', async () => {
  const AT_MAX = { version: MAX_VERSION, confirmed: true };
  const cases: [Record<string, unknown>, string, unknown?][] = [
    [{ exception_type: 'STUCK_IN_TRANSIT' }, '409 REDELIVERY_NOT_APPLICABLE'],
    [{ status: 'RETURNING' }, '409 CASE_CLOSED'],
    [{ status: 'RESCUED' }, '409 CASE_CLOSED'],
    [{ status: 'REATTEMPT_REQUESTED' }, '409 REDELIVERY_ALREADY_OPEN'],
    [
      { shipment: { id: SHIPMENT, current_status: 'DELIVERED', carrier_account_id: ACCOUNT } },
      '409 REDELIVERY_NOT_APPLICABLE',
    ],
    [{ version: 5 }, '409 VERSION_CONFLICT'],
    [{ version: MAX_VERSION }, '409 CASE_VERSION_EXHAUSTED', AT_MAX],
  ];
  for (const [caseRow, expected, body = BODY] of cases) {
    const f = fixture({ caseRow, decision: { allowed: true } });
    assert.equal(await failure(f.service.request(as(OWNER), CASE, body, KEY, 'c')), expected);
    assert.equal(f.requests.length + f.audits.length, 0);
  }
});

test('AC-EXC-04-05: permission, scope, unconfirmed and malformed commands are refused', async () => {
  const run = (o: Opts, actor: string, body: unknown, key: unknown, id = CASE) =>
    failure(fixture(o).service.request(as(actor), id, body, key, 'c'));
  assert.equal(
    await run({ perms: ['shipment:track_exceptions'] }, OWNER, BODY, KEY),
    '403 FORBIDDEN_PERMISSION_REQUIRED'
  );
  assert.equal(await run({ scopes: [W2] }, AGENT, BODY, KEY), '404 RESOURCE_NOT_FOUND');
  assert.equal(
    await run({ caseRow: { warehouse_id: null } }, AGENT, BODY, KEY),
    '404 RESOURCE_NOT_FOUND'
  );
  assert.equal(await run({}, OWNER, BODY, KEY, 'not-a-uuid'), '404 RESOURCE_NOT_FOUND');
  assert.equal(
    await run({}, OWNER, { version: 3 }, KEY),
    '400 VALIDATION_ERROR CONFIRMATION_REQUIRED'
  );
  assert.equal(
    await run({}, OWNER, { version: 3, confirmed: 'true' }, KEY),
    '400 VALIDATION_ERROR CONFIRMATION_REQUIRED'
  );
  assert.equal(await run({}, OWNER, BODY, 'short'), '400 VALIDATION_ERROR INVALID');
  assert.throws(
    () => redeliveryInput({ ...BODY, merchant_id: SHOP }),
    (e: any) => (e.getResponse() as any).error.fields[0].code === 'UNKNOWN_FIELD'
  );
  // Tenant-wide reading never grants the write; a placeless case needs every grant.
  const scopes = {
    tenantWide: true,
    branches: { all: false, ids: [] },
    warehouses: { all: false, ids: [W1] },
  };
  assert.equal(caseWritable(scopes, { branch_id: null, warehouse_id: W2 }), false);
  assert.equal(caseWritable(scopes, { branch_id: null, warehouse_id: null }), false);
  assert.equal(caseWritable(scopes, { branch_id: null, warehouse_id: W1 }), true);
});

test('AC-EXC-04-05: strict body, undecodable path id and canonical filter payloads', () => {
  assert.deepEqual(parseRedeliveryBody('{"version":1.0,"confirmed":true}'), {
    problem: 'not_integer',
  });
  assert.deepEqual(parseRedeliveryBody('{"version":1,"version":3,"confirmed":true}'), {
    problem: 'duplicate_key',
  });
  assert.deepEqual(parseRedeliveryBody('{"version":3,"confirmed":true}'), { value: BODY });
  assert.equal(
    rewriteRedeliveryPath('http://h/api/v1/exceptions/%FF/redelivery'),
    'http://h/api/v1/exceptions/invalid/redelivery'
  );
  const error = { code: 'X', message: 'm', retryable: false, request_id: CASE };
  assert.equal(canonicalPayload({ error: { ...error, request_id: 'raw text' } }), null);
  assert.deepEqual(canonicalPayload({ error: { ...error, other: 1 } }), error);
});
