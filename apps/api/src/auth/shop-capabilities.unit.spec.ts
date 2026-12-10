import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from './auth.service';
import { capabilityMap, requireCapability } from './capability-gate';
import { CAPABILITIES } from './shop-entitlement';
import { capabilityCommand, ShopEntitlementsService } from './shop-entitlements.service';
import { assertWithinLimit, countUsage } from './shop-limits';
import { limitsCommand, ShopLimitsService } from './shop-limits.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const ADMIN = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SESSION = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const CORRELATION = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const actor = { sessionId: SESSION, userId: ADMIN, sessionTokenHash: 'hash' };
const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;

type Assignment = { enabled: boolean; version: number; effective_until: Date | null };

function catalog(overrides: Partial<Record<string, Assignment>> = {}) {
  return CAPABILITIES.map((id) => ({
    id,
    default_enabled: true,
    assignments: overrides[id] ? [overrides[id]!] : [],
  }));
}

async function outcome(run: () => Promise<unknown>) {
  try {
    return { status: 200, data: await run() };
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, String(err));
    const body = err.getResponse() as { error: Record<string, unknown> };
    return { status: err.getStatus(), code: body.error.code as string, error: body.error };
  }
}

function adminFixture({
  overrides = {} as Partial<Record<string, Assignment>>,
  limitRow = null as Record<string, unknown> | null,
  counts = { users: 2, invitations: 1, warehouses: 3, branches: 1, accounts: 0 },
  // When the operator last passed MFA, per session read (L7: a change needs it within 30 minutes).
  verifiedAt = (): Date => new Date(),
} = {}) {
  const calls: string[] = [];
  const audits: Record<string, unknown>[] = [];
  const upserts: Record<string, unknown>[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => {
        calls.push('session');
        return {
          merchant_id: null,
          auth_assurance: 'MFA',
          mfa_verified_at: verifiedAt(),
          user: { merchant_id: null, role: 'PLATFORM_ADMIN', status: 'ACTIVE' },
        };
      },
    },
    $queryRaw: async (sql: TemplateStringsArray) => {
      if (sql.join('?').includes('AS occupied'))
        return [{ occupied: BigInt(counts.users + counts.invitations) }];
      calls.push('lock');
      return [];
    },
    merchant: {
      findUnique: async () => {
        calls.push('merchant');
        return { id: SHOP, name: 'Shop A', status: 'active' };
      },
    },
    productCapability: {
      findMany: async () => catalog(overrides),
      findUnique: async ({ where }: { where: { id: string } }) => {
        calls.push('policy');
        return catalog(overrides).find((r) => r.id === where.id) ?? null;
      },
    },
    shopEntitlement: {
      upsert: async (args: Record<string, unknown>) => {
        calls.push('upsert');
        upserts.push(args);
      },
    },
    shopLimit: {
      findUnique: async () => limitRow,
      upsert: async (args: Record<string, unknown>) => {
        calls.push('upsert');
        upserts.push(args);
      },
    },
    user: { count: async () => counts.users },
    invitation: { count: async () => counts.invitations },
    warehouse: { count: async () => counts.warehouses },
    branch: { count: async () => counts.branches },
    carrierAccount: { count: async () => counts.accounts },
    $executeRaw: async () => {
      calls.push('write lock');
      return 1;
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.push('audit');
        audits.push(data);
      },
    },
  };
  const db = { $transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx) };
  return {
    tx,
    calls,
    audits,
    upserts,
    entitlements: new ShopEntitlementsService(db as never),
    limits: new ShopLimitsService(db as never),
  };
}

const command = (extra: Record<string, unknown> = {}) => ({
  enabled: false,
  expected_version: 0,
  reason: 'PLATFORM_REVIEW',
  note: 'Tạm khoá theo yêu cầu',
  ...extra,
});

test('D3 every catalog capability defaults to enabled at version zero', async () => {
  const f = adminFixture();
  const res = (await f.entitlements.list(SHOP, actor)) as {
    capabilities: { capability_id: string; enabled: boolean; source: string; version: number }[];
  };
  assert.deepEqual(
    res.capabilities.map((c) => [c.capability_id, c.enabled, c.source, c.version]),
    CAPABILITIES.map((id) => [id, true, 'default', 0])
  );
});

test('D4 an override with an expiry is in force until it lapses, then the default applies', async () => {
  const future = adminFixture({
    overrides: {
      CLAIMS: { enabled: false, version: 2, effective_until: new Date(Date.now() + HOUR) },
    },
  });
  const [claims] = (
    (await future.entitlements.list(SHOP, actor)) as { capabilities: any[] }
  ).capabilities.filter((c) => c.capability_id === 'CLAIMS');
  assert.deepEqual(
    [claims.enabled, claims.source, claims.version, claims.override.lapsed],
    [false, 'explicit', 2, false]
  );
  const lapsed = adminFixture({
    overrides: {
      CLAIMS: { enabled: false, version: 2, effective_until: new Date(Date.now() - 1) },
    },
  });
  const [after] = (
    (await lapsed.entitlements.list(SHOP, actor)) as { capabilities: any[] }
  ).capabilities.filter((c) => c.capability_id === 'CLAIMS');
  assert.deepEqual(
    [after.enabled, after.source, after.version, after.override.lapsed],
    [true, 'default', 2, true]
  );
});

test('D4 setting a capability writes the next version, the expiry and one audit with the note', async () => {
  const f = adminFixture();
  const until = new Date(Date.now() + 24 * HOUR).toISOString();
  const res = (await f.entitlements.set(
    SHOP,
    'DATA_EXPORT',
    actor,
    CORRELATION,
    command({ effective_until: until })
  )) as {
    capability: Record<string, unknown>;
  };
  assert.equal(res.capability.version, 1);
  assert.equal(res.capability.enabled, false);
  assert.deepEqual(res.capability.override, {
    enabled: false,
    effective_until: until,
    lapsed: false,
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
  const upsert = f.upserts[0] as { create: Record<string, unknown> };
  assert.equal((upsert.create.effective_until as Date).toISOString(), until);
  assert.equal(f.audits[0].action, 'shop.entitlement_changed');
  assert.equal(f.audits[0].merchant_id, null);
  assert.equal(f.audits[0].reason, 'PLATFORM_REVIEW');
  assert.equal((f.audits[0].new_value as Record<string, unknown>).note, 'Tạm khoá theo yêu cầu');
  assert.equal((f.audits[0].new_value as Record<string, unknown>).correlation_id, CORRELATION);
});

test('D2 a stale version conflicts, a replay writes nothing, an unknown capability is 404', async () => {
  const stale = adminFixture({
    overrides: { CLAIMS: { enabled: false, version: 3, effective_until: null } },
  });
  const res = await outcome(() =>
    stale.entitlements.set(SHOP, 'CLAIMS', actor, CORRELATION, command({ expected_version: 2 }))
  );
  assert.deepEqual([res.status, res.code], [409, 'VERSION_CONFLICT']);
  const replay = adminFixture({
    overrides: { CLAIMS: { enabled: false, version: 3, effective_until: null } },
  });
  const same = await outcome(() =>
    replay.entitlements.set(SHOP, 'CLAIMS', actor, CORRELATION, command({ expected_version: 3 }))
  );
  assert.equal(same.status, 200);
  for (const f of [stale, replay])
    assert.ok(!f.calls.includes('upsert') && !f.calls.includes('audit'));
  // A lapsed override is not "in force", so re-applying it writes a new version.
  const lapsed = adminFixture({
    overrides: {
      CLAIMS: { enabled: false, version: 3, effective_until: new Date(Date.now() - 1) },
    },
  });
  const renewed = await outcome(() =>
    lapsed.entitlements.set(SHOP, 'CLAIMS', actor, CORRELATION, command({ expected_version: 3 }))
  );
  assert.equal((renewed.data as { capability: { version: number } }).capability.version, 4);
  const unknown = adminFixture();
  const missing = await outcome(() =>
    unknown.entitlements.set(SHOP, 'NOPE', actor, CORRELATION, command())
  );
  assert.deepEqual([missing.status, missing.code], [404, 'NOT_FOUND']);
  assert.equal(unknown.calls.length, 0);
});

test('D2 the capability command needs a reason, a 1–500 character note and a future expiry', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  for (const bad of [
    command({ reason: 'OTHER' }),
    command({ note: '' }),
    command({ note: '   ' }),
    command({ note: 'x'.repeat(501) }),
    command({ enabled: 'no' }),
    command({ extra: 1 }),
    command({ effective_until: '2026-12-08T00:00:00Z' }),
    command({ effective_until: '2028-12-09T00:00:00Z' }),
    command({ effective_until: 'tomorrow' }),
    command({ expected_version: -1 }),
  ]) {
    assert.throws(
      () => capabilityCommand(bad, now),
      (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 400
    );
  }
  assert.equal(capabilityCommand(command({ note: 'x'.repeat(500) }), now).note.length, 500);
  assert.equal(capabilityCommand(command({ effective_until: null }), now).effective_until, null);
});

test('the gate reads once per request scope, refuses with CAPABILITY_DISABLED and skips shopless callers', async () => {
  let reads = 0;
  const db = {
    productCapability: {
      findMany: async () => {
        reads++;
        return catalog({ BULK_IMPORT: { enabled: false, version: 1, effective_until: null } });
      },
    },
  };
  const request = {};
  await requireCapability(db as never, SHOP, 'CLAIMS', request);
  const res = await outcome(() => requireCapability(db as never, SHOP, 'BULK_IMPORT', request));
  assert.deepEqual(
    [res.status, res.code, res.error?.capability],
    [403, 'CAPABILITY_DISABLED', 'BULK_IMPORT']
  );
  assert.equal(reads, 1);
  await requireCapability(db as never, SHOP, 'CLAIMS', {});
  assert.equal(reads, 2);
  await requireCapability(db as never, null, 'BULK_IMPORT');
  assert.equal(reads, 2);
  const map = await capabilityMap(db as never, SHOP);
  assert.equal(map.BULK_IMPORT, false);
  assert.equal(map.DATA_EXPORT, true);
  const down = { productCapability: { findMany: async () => Promise.reject(new Error('down')) } };
  // The request's first read is reused even if the store fails later in the same request.
  await requireCapability(down as never, SHOP, 'CLAIMS', request);
  const scope = {};
  const unavailable = await outcome(() => requireCapability(down as never, SHOP, 'CLAIMS', scope));
  assert.deepEqual([unavailable.status, unavailable.code], [503, 'SERVICE_UNAVAILABLE']);
});

test('D5 limits read with usage, write the next version with audit, and may go below usage', async () => {
  const f = adminFixture();
  const read = (await f.limits.get(SHOP, actor)) as Record<string, unknown>;
  assert.equal(read.version, 0);
  assert.deepEqual(read.limits, {
    max_active_users: null,
    max_warehouses: null,
    max_branches: null,
    max_carrier_accounts: null,
  });
  assert.deepEqual(read.usage, {
    max_active_users: 3,
    max_warehouses: 3,
    max_branches: 1,
    max_carrier_accounts: 0,
  });
  const limits = {
    max_active_users: 5,
    max_warehouses: 1,
    max_branches: null,
    max_carrier_accounts: 0,
  };
  const res = (await f.limits.set(SHOP, actor, CORRELATION, {
    expected_version: 0,
    reason: 'SHOP_REQUEST',
    note: 'Gói thử',
    limits,
  })) as Record<string, unknown>;
  assert.equal(res.version, 1);
  assert.deepEqual(res.limits, limits);
  assert.equal(f.audits[0].action, 'shop.limits_changed');
  assert.deepEqual((f.audits[0].new_value as Record<string, unknown>).usage, read.usage);
  const stale = adminFixture({ limitRow: { version: 2, ...limits } });
  const conflict = await outcome(() =>
    stale.limits.set(SHOP, actor, CORRELATION, {
      expected_version: 1,
      reason: 'SHOP_REQUEST',
      note: 'x',
      limits,
    })
  );
  assert.deepEqual([conflict.status, conflict.code], [409, 'VERSION_CONFLICT']);
  const replay = adminFixture({ limitRow: { version: 2, ...limits } });
  await replay.limits.set(SHOP, actor, CORRELATION, {
    expected_version: 2,
    reason: 'SHOP_REQUEST',
    note: 'x',
    limits,
  });
  assert.ok(!replay.calls.includes('upsert') && !replay.calls.includes('audit'));
});

test('L7 capability and limit changes need MFA verified in the last 30 minutes; reads do not', async () => {
  const stale = () => new Date(Date.now() - 31 * MINUTE);
  const limitsBody = {
    expected_version: 0,
    reason: 'SHOP_REQUEST',
    note: 'Gói thử',
    limits: { max_active_users: 1, max_warehouses: 1, max_branches: 1, max_carrier_accounts: 1 },
  };
  const writes: [string, (f: ReturnType<typeof adminFixture>) => Promise<unknown>][] = [
    ['capability', (f) => f.entitlements.set(SHOP, 'DATA_EXPORT', actor, CORRELATION, command())],
    ['limits', (f) => f.limits.set(SHOP, actor, CORRELATION, limitsBody)],
    [
      'FEAT-ADM-04 alias',
      (f) =>
        f.entitlements.execute(SHOP, actor, CORRELATION, {
          raw: { enabled: false, expected_version: 0, reason: 'PLATFORM_REVIEW' },
        }),
    ],
    // The body is not read before the refusal, so an invalid one gets the same answer.
    ['invalid body', (f) => f.limits.set(SHOP, actor, CORRELATION, {})],
  ];
  for (const [label, write] of writes) {
    const f = adminFixture({ verifiedAt: stale });
    const refused = await outcome(() => write(f));
    assert.deepEqual([refused.status, refused.code], [403, 'MFA_FRESH_AUTH_REQUIRED'], label);
    // Refused at the first operator check: no lock, no shop read, no write, no audit.
    assert.deepEqual(f.calls, ['session'], label);
    assert.equal(f.upserts.length + f.audits.length, 0, label);
  }
  const reads = adminFixture({ verifiedAt: stale });
  assert.equal(((await reads.limits.get(SHOP, actor)) as { version: number }).version, 0);
  assert.equal(
    ((await reads.entitlements.list(SHOP, actor)) as { capabilities: unknown[] }).capabilities
      .length,
    CAPABILITIES.length
  );

  // MFA that goes stale while the change waits for the shop lock is refused under the lock.
  let n = 0;
  const racing = adminFixture({ verifiedAt: () => (++n === 1 ? new Date() : stale()) });
  const late = await outcome(() =>
    racing.entitlements.set(SHOP, 'DATA_EXPORT', actor, CORRELATION, command())
  );
  assert.deepEqual([late.status, late.code], [403, 'MFA_FRESH_AUTH_REQUIRED']);
  assert.deepEqual(racing.calls, ['session', 'lock', 'lock', 'session']);
  assert.equal(racing.upserts.length + racing.audits.length, 0);

  // 29 minutes is still fresh.
  const recent = adminFixture({ verifiedAt: () => new Date(Date.now() - 29 * MINUTE) });
  const saved = (await recent.limits.set(SHOP, actor, CORRELATION, limitsBody)) as {
    version: number;
  };
  assert.equal(saved.version, 1);
  assert.equal(recent.audits.length, 1);
});

test('D5 the limits command needs all four keys as integers 0–100000 or null', () => {
  const ok = {
    expected_version: 0,
    reason: 'TRIAL',
    note: 'n',
    limits: {
      max_active_users: null,
      max_warehouses: 0,
      max_branches: 100000,
      max_carrier_accounts: 2,
    },
  };
  assert.equal(limitsCommand(ok).limits.max_branches, 100000);
  for (const limits of [
    { max_active_users: null, max_warehouses: 0, max_branches: 1 },
    { ...ok.limits, extra: 1 },
    { ...ok.limits, max_warehouses: -1 },
    { ...ok.limits, max_warehouses: 1.5 },
    { ...ok.limits, max_warehouses: '2' },
    { ...ok.limits, max_warehouses: 100001 },
  ]) {
    assert.throws(
      () => limitsCommand({ ...ok, limits }),
      (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 400
    );
  }
});

test('D5 an addition at the limit is 409 SHOP_LIMIT_REACHED with the count; unlimited skips the usage count', async () => {
  const none = adminFixture();
  await assertWithinLimit(none.tx as never, SHOP, 'max_warehouses');
  assert.ok(none.calls.includes('write lock'));
  const full = adminFixture({
    limitRow: {
      version: 1,
      max_active_users: 3,
      max_warehouses: 3,
      max_branches: 2,
      max_carrier_accounts: null,
    },
  });
  const res = await outcome(() => assertWithinLimit(full.tx as never, SHOP, 'max_warehouses'));
  assert.deepEqual(
    [res.status, res.code, res.error?.current, res.error?.limit, res.error?.limit_key],
    [409, 'SHOP_LIMIT_REACHED', 3, 3, 'max_warehouses']
  );
  // Pending invitations count toward active users: 2 users + 1 invitation = 3 of 3.
  const users = await outcome(() => assertWithinLimit(full.tx as never, SHOP, 'max_active_users'));
  assert.deepEqual([users.status, users.error?.current], [409, 3]);
  await assertWithinLimit(full.tx as never, SHOP, 'max_branches');
  assert.ok(full.calls.includes('write lock'));
});

test('an addition waiting on a limit change reads the committed cap', async () => {
  let cap = 3;
  const tx = {
    shopLimit: { findUnique: async () => ({ max_branches: cap }) },
    $executeRaw: async () => {
      cap = 1;
      return 1;
    },
    branch: { count: async () => 1 },
  };
  const res = await outcome(() => assertWithinLimit(tx as never, SHOP, 'max_branches'));
  assert.deepEqual([res.code, res.error?.limit], ['SHOP_LIMIT_REACHED', 1]);
});

test('accepting an invitation between reads cannot hide its occupied seat', async () => {
  let users = 1;
  let pending = 1;
  const now = new Date();
  const accept = () => {
    users++;
    pending--;
  };
  const tx = {
    user: {
      count: async () => {
        const before = users;
        accept();
        return before;
      },
    },
    invitation: { count: async () => pending },
    $queryRaw: async (sql: TemplateStringsArray, ...args: unknown[]) => {
      assert.match(sql.join('?'), /FROM users[\s\S]*FROM invitations/);
      assert.deepEqual(args, [SHOP, SHOP, now]);
      const occupied = BigInt(users + pending);
      accept();
      return [{ occupied }];
    },
  };
  assert.equal(await countUsage(tx as never, SHOP, 'max_active_users', now), 2);
});
