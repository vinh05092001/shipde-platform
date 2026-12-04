import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { listInput } from '../settlement-policies/settlement-policy-input';
import { MissingStatementListService } from './missing-statement-list.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '44444444-4444-4444-8444-444444444444';
const ACC = '22222222-2222-4222-8222-222222222222';
const ACC2 = '33333333-3333-4333-8333-333333333333';
const FOREIGN = '55555555-5555-4555-8555-555555555555';
const actor = { merchantId: SHOP, userId: USER, sessionId: 'sess' } as ActorContext;

type Opts = {
  role?: string;
  perms?: string[];
  session?: 'ACTIVE' | 'REVOKED';
  shipments?: { id: string; carrier_account_id: string; delivered_at: Date | null }[];
  warehouses?: string[];
};

function fake(o: Opts = {}) {
  const log: { op: string; arg: any }[] = [];
  const role = o.role ?? 'OWNER';
  const shopAccounts = [ACC, ACC2];
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: o.session ?? 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findUnique: async () => ({ status: 'ACTIVE', merchant_id: SHOP, role, custom_role_id: null }),
      findFirst: async () => ({
        role,
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: o.warehouses ?? ['*'],
        carrier_account_scopes: [ACC],
      }),
    },
    warehouse: { findMany: async () => [] },
    branch: { findMany: async () => [] },
    carrierAccount: {
      findMany: async (arg: any) => {
        log.push({ op: 'accounts', arg });
        const json = JSON.stringify(arg.where);
        const scoped = json.includes(`"in":["${ACC}"]`) ? [ACC] : shopAccounts;
        const filter = arg.where.AND.find((w: any) => typeof w.id === 'string')?.id;
        return scoped.filter((id) => filter === undefined || id === filter).map((id) => ({ id }));
      },
    },
    $queryRaw: async (q: any) => {
      log.push({ op: 'page', arg: q });
      return (o.shipments ?? []).map((s) => ({ tracking_code: 'GHN1', ...s }));
    },
    settlementPolicyVersion: {
      findMany: async (arg: any) => (log.push({ op: 'policies', arg }), []),
    },
  };
  const db = {
    $transaction: async (fn: any, opts: any) => (log.push({ op: 'tx', arg: opts }), fn(tx)),
  };
  const rbac = { getActorPermissions: async () => o.perms ?? ['reconciliation:run_review_audit'] };
  return { service: new MissingStatementListService(db as never, rbac as never), log };
}

const q = (query: Record<string, unknown> = {}) => listInput(query);
const status = async (p: Promise<unknown>) => {
  try {
    await p;
    return 200;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return [err.getStatus(), err.code, err.next_action];
  }
};

test('AC-MIS-01-07 one snapshot reads the granted accounts, one page + 1 and the policies of that page', async () => {
  const shipments = [
    { id: 'a', carrier_account_id: ACC, delivered_at: null },
    { id: 'b', carrier_account_id: ACC, delivered_at: null },
    { id: 'c', carrier_account_id: ACC2, delivered_at: null },
  ];
  const { service, log } = fake({ shipments });
  const page = await service.list(actor, q({ page_size: '2' }));
  assert.equal(log[0].arg.isolationLevel, 'RepeatableRead');
  assert.deepEqual(log.find((l) => l.op === 'accounts')?.arg.where.AND[0], { merchant_id: SHOP });
  const sql = log.find((l) => l.op === 'page')?.arg;
  assert.deepEqual(sql.values, [SHOP, [ACC, ACC2], 3, 0], 'owner: all shop accounts, no scope');
  assert.equal(page.has_more, true);
  assert.deepEqual(
    page.items.map((i) => i.shipment_id),
    ['a', 'b'],
    'the extra row is dropped'
  );
  const policies = log.find((l) => l.op === 'policies')?.arg.where;
  assert.deepEqual(policies.carrier_account_id, { in: [ACC] }, 'only accounts on the page');

  // A scoped user: only granted accounts and the warehouse clause.
  const scoped = fake({ role: 'ACCOUNTANT', warehouses: [] });
  await scoped.service.list(actor, q());
  const s = scoped.log.find((l) => l.op === 'page')?.arg;
  assert.deepEqual(s.values[1], [ACC]);
  assert.match(s.text, /NOT \(s\.branch_id IS NULL AND s\.warehouse_id IS NULL\)/);
});

test('AC-MIS-01-08 permission, session, foreign filter and query validation', async () => {
  assert.deepEqual(await status(fake({ perms: [] }).service.list(actor, q())), [
    403,
    'FORBIDDEN',
    undefined,
  ]);
  assert.equal(
    await status(fake({ perms: ['reconciliation:view_audit'] }).service.list(actor, q())),
    200
  );
  assert.deepEqual(await status(fake({ session: 'REVOKED' }).service.list(actor, q())), [
    401,
    'SESSION_INVALID',
    'LOGIN',
  ]);
  assert.deepEqual(await status(fake({ role: 'PLATFORM_ADMIN' }).service.list(actor, q())), [
    403,
    'FORBIDDEN',
    undefined,
  ]);

  for (const filter of [FOREIGN, ACC2]) {
    // Another shop's account, or one outside a scoped user's grants: an empty page, no read.
    const f = fake({ role: 'ACCOUNTANT' });
    const page = await f.service.list(actor, q({ carrier_account_id: filter }));
    assert.deepEqual(page, { items: [], has_more: false });
    assert.equal(
      f.log.some((l) => l.op === 'page'),
      false
    );
  }

  for (const [query, field] of [
    [{ carrier_account_id: 'nope' }, 'carrier_account_id'],
    [{ page: '0' }, 'page'],
    [{ page_size: '201' }, 'page_size'],
  ] as const) {
    assert.throws(
      () => listInput(query),
      (err: CanonicalApiException) =>
        err.getStatus() === 400 && JSON.stringify(err.getResponse()).includes(`"field":"${field}"`)
    );
  }
});

test('AC-MIS-01-08 a serialization failure is a retryable 503', async () => {
  const db = {
    $transaction: async () => {
      throw Object.assign(new Error('could not serialize access'), { code: 'P2034' });
    },
  };
  const service = new MissingStatementListService(db as never, {} as never);
  assert.deepEqual(await status(service.list(actor, q())), [503, 'SERVICE_UNAVAILABLE', undefined]);
});
