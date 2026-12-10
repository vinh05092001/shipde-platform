import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from './auth.service';
import { ShopEntitlementsService, type Operator } from './shop-entitlements.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const ADMIN = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SESSION = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const CORRELATION = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const actor: Operator = { sessionId: SESSION, userId: ADMIN, sessionTokenHash: 'hash' };

/** One operator session, one shop and an optional explicit assignment, recording every call. */
function fixture({
  role = 'PLATFORM_ADMIN',
  userMerchant = null as string | null,
  shopStatus = 'active' as string | null,
  assignment = null as { enabled: boolean; version: number } | null,
  storeDown = false,
} = {}) {
  // FEAT-ADM-06 L7: a change needs MFA verified in the last 30 minutes; this operator has it.
  const calls: string[] = [];
  const audits: Record<string, unknown>[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => {
        calls.push('session');
        return {
          merchant_id: null,
          auth_assurance: 'MFA',
          mfa_verified_at: new Date(),
          user: { merchant_id: userMerchant, role, status: 'ACTIVE' },
        };
      },
    },
    $queryRaw: async () => {
      calls.push('lock');
      return [];
    },
    merchant: {
      findUnique: async () => {
        calls.push('merchant');
        return shopStatus ? { id: SHOP, name: 'Shop A', status: shopStatus } : null;
      },
    },
    productCapability: {
      findUnique: async () => {
        calls.push('policy');
        if (storeDown) throw new Error('store down');
        return { default_enabled: true, assignments: assignment ? [assignment] : [] };
      },
    },
    shopEntitlement: {
      upsert: async () => {
        calls.push('upsert');
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.push('audit');
        audits.push(data);
      },
    },
  };
  const db = { $transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx) };
  const service = new ShopEntitlementsService(db as never);
  return { service, calls, audits };
}

async function outcome(run: () => Promise<unknown>) {
  try {
    return { status: 200, data: await run() };
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, String(err));
    const body = err.getResponse() as { error: { code: string } };
    return { status: err.getStatus(), code: body.error.code };
  }
}

const write = (enabled: boolean, expected_version: number, reason = 'PLATFORM_REVIEW') => ({
  raw: { enabled, expected_version, reason },
});

test('AC2 a shop-bound or tenant identity is refused before the target is resolved', async () => {
  for (const f of [fixture({ role: 'OWNER' }), fixture({ userMerchant: SHOP })]) {
    const res = await outcome(() => f.service.execute(SHOP, actor, CORRELATION, write(false, 0)));
    assert.deepEqual([res.status, res.code], [403, 'FORBIDDEN']);
    assert.ok(!f.calls.includes('merchant') && !f.calls.includes('lock'));
  }
});

test('an unknown shop is 404 and a paused shop is refused with its own code', async () => {
  const missing = fixture({ shopStatus: null });
  assert.deepEqual(await outcome(() => missing.service.execute(SHOP, actor, CORRELATION)), {
    status: 404,
    code: 'NOT_FOUND',
  });
  for (const raw of [undefined, write(false, 0)]) {
    const paused = fixture({ shopStatus: 'SUSPENDED' });
    const res = await outcome(() => paused.service.execute(SHOP, actor, CORRELATION, raw));
    assert.deepEqual([res.status, res.code], [403, 'SHOP_INACTIVE']);
    assert.ok(!paused.calls.includes('upsert') && !paused.calls.includes('audit'));
  }
});

test('AC5 a stale version is 409 and a replay of the current state writes nothing', async () => {
  const stale = fixture({ assignment: { enabled: false, version: 2 } });
  const res = await outcome(() => stale.service.execute(SHOP, actor, CORRELATION, write(true, 1)));
  assert.deepEqual([res.status, res.code], [409, 'VERSION_CONFLICT']);
  const replay = fixture({ assignment: { enabled: false, version: 2 } });
  const same = await outcome(() =>
    replay.service.execute(SHOP, actor, CORRELATION, write(false, 2))
  );
  assert.equal(same.status, 200);
  assert.deepEqual(same.data, {
    merchant_id: SHOP,
    shop_name: 'Shop A',
    capability_id: 'CARRIER_PERFORMANCE_READ',
    enabled: false,
    source: 'explicit',
    version: 2,
  });
  for (const f of [stale, replay])
    assert.ok(!f.calls.includes('upsert') && !f.calls.includes('audit'));
});

test('AC5 a transition locks the shop, re-checks the operator and writes one platform audit', async () => {
  const f = fixture();
  const res = await outcome(() => f.service.execute(SHOP, actor, CORRELATION, write(false, 0)));
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, {
    merchant_id: SHOP,
    shop_name: 'Shop A',
    capability_id: 'CARRIER_PERFORMANCE_READ',
    enabled: false,
    source: 'explicit',
    version: 1,
  });
  assert.deepEqual(f.calls, [
    'session',
    'lock',
    'lock',
    'session',
    'merchant',
    'policy',
    'upsert',
    'audit',
  ]);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].merchant_id, null);
  assert.equal(f.audits[0].entity_id, SHOP);
  assert.equal(f.audits[0].user_id, ADMIN);
  assert.equal(f.audits[0].reason, 'PLATFORM_REVIEW');
  assert.deepEqual(f.audits[0].new_value, {
    capability_id: 'CARRIER_PERFORMANCE_READ',
    enabled: false,
    source: 'explicit',
    version: 1,
    correlation_id: CORRELATION,
  });
});

test('an invalid command is 400 and a store failure is 503, both without writes', async () => {
  for (const raw of [
    { enabled: false, expected_version: 0 },
    { enabled: 'no', expected_version: 0, reason: 'SHOP_REQUEST' },
    { enabled: false, expected_version: -1, reason: 'SHOP_REQUEST' },
    { enabled: false, expected_version: 0, reason: 'OTHER' },
    { enabled: false, expected_version: 0, reason: 'SHOP_REQUEST', extra: 1 },
  ]) {
    const f = fixture();
    const res = await outcome(() => f.service.execute(SHOP, actor, CORRELATION, { raw }));
    assert.deepEqual([res.status, res.code], [400, 'VALIDATION_ERROR']);
    assert.ok(!f.calls.includes('upsert'));
  }
  const down = fixture({ storeDown: true });
  const res = await outcome(() => down.service.execute(SHOP, actor, CORRELATION, write(false, 0)));
  assert.deepEqual([res.status, res.code], [503, 'SERVICE_UNAVAILABLE']);
  assert.ok(!down.calls.includes('upsert'));
});
