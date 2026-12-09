import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { APP_CONFIG } from '../config.token';
import { CARRIER_PROBE } from './carrier-probe';
import { Prisma } from '@prisma/client';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { CarrierAccountsModule } from './carrier-accounts.module';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CarrierVault } from './carrier-vault';
import { CAN_SERVICE_TEST, VerificationQueue } from './verification-queue';
import { ConnectQueueConsumer } from './connect-consumer';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';

type CanService = (carrier: string, env: string) => boolean;
const actor = { userId: randomUUID(), merchantId: randomUUID(), sessionId: randomUUID() };
const grants = ['*'];

type HarnessOpts = {
  live?: boolean;
  role?: 'OWNER' | 'OPS_CSKH' | 'WAREHOUSE' | 'ACCOUNTANT' | 'PLATFORM_ADMIN';
  customRoleId?: string;
  store_scopes?: string[];
  warehouse_scopes?: string[];
  carrier_account_scopes?: string[];
  authAssurance?: 'PASSWORD' | 'MFA';
  mfaVerifiedAt?: Date | null;
};

/** Reads succeed only through the transaction client; the root client refuses them. */
function harness(
  vault: CarrierVault,
  canService: (carrier: string, env: string) => boolean,
  permissions = new Set(['iam:connect_observe_token']),
  lockAndAuthorizeActor?: () => Promise<unknown>,
  opts: HarnessOpts = {}
) {
  const role = opts.role ?? 'OWNER';
  const custom_role_id = opts.customRoleId ?? null;
  const member = {
    role,
    custom_role_id,
    store_scopes: opts.store_scopes ?? grants,
    warehouse_scopes: opts.warehouse_scopes ?? grants,
    carrier_account_scopes: opts.carrier_account_scopes ?? grants,
  };
  const actorSnapshot = {
    ...actor,
    role,
    customRoleId: opts.customRoleId,
    authAssurance: opts.authAssurance ?? 'PASSWORD',
    mfaVerifiedAt: opts.mfaVerifiedAt ?? null,
  };
  const lock = lockAndAuthorizeActor ?? (async () => ({ actorSnapshot, permSet: permissions }));
  const calls: string[] = [];
  const writes: Array<[string, Record<string, unknown>]> = [];
  const deniedAudits: Record<string, unknown>[] = [];
  const write = (table: string) => async (args: { data: Record<string, unknown> }) => {
    writes.push([table, args.data]);
    return { id: randomUUID(), account_id: args.data.account_id };
  };
  const refuse = () => Promise.reject(new Error('read outside the transaction'));
  const tx = {
    $executeRaw: async () => 0,
    shopLimit: { findUnique: async () => null },
    $queryRaw: async () => [],
    deviceSession: { findFirst: async () => (calls.push('session'), { id: actor.sessionId }) },
    user: { findFirst: async () => (calls.push('grants'), member) },
    carrierAccount: {
      findMany: async () => (calls.push('rows'), []),
      findFirst: async () => null,
      create: write('account'),
    },
    carrierCredentialVersion: { create: write('version') },
    carrierTestRequest: { findUnique: async () => null, create: write('request') },
    auditLog: { create: write('audit') },
  };
  const db = {
    user: { findFirst: refuse },
    carrierAccount: { findMany: refuse },
    auditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        deniedAudits.push(args.data);
        return { id: randomUUID() };
      },
    },
    $transaction: async (
      fn: (client: typeof tx) => unknown,
      opts?: { isolationLevel?: string }
    ) => {
      calls.push(`tx:${opts?.isolationLevel}`);
      return fn(tx);
    },
  };
  const rbac = {
    getActorPermissions: async (_actor: unknown, client?: unknown) => {
      calls.push(client === tx ? 'permissions' : 'permissions outside the transaction');
      return [...permissions];
    },
    lockAndAuthorizeActor: lock,
  };
  const service = new CarrierAccountsService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService,
    vault,
    new VerificationQueue(canService),
    { CARRIER_MODE: opts.live ? 'live' : 'disabled' }
  );
  return { service, calls, writes, deniedAudits, db };
}

function rejectsWith(status: number, code: string) {
  return (err: unknown) =>
    err instanceof CanonicalApiException && err.getStatus() === status && err.code === code;
}

test('AC-CAR-02-02 list reads permissions, grants and rows on one RepeatableRead snapshot', async () => {
  const { service, calls } = harness(new CarrierVault(), () => true);
  assert.deepEqual(await service.list(actor, { page: 1, page_size: 50 }, randomUUID()), []);
  assert.deepEqual(calls, ['tx:RepeatableRead', 'session', 'permissions', 'grants', 'rows']);
});

test('AC-CAR-02-05 default providers without a vault key answer CARRIER_VERIFICATION_UNAVAILABLE', async () => {
  const saved = process.env.CARRIER_VAULT_KEY;
  delete process.env.CARRIER_VAULT_KEY;
  const module = await Test.createTestingModule({ imports: [CarrierAccountsModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'live' })
    .overrideProvider(PrismaService)
    .useValue({})
    .overrideProvider(CARRIER_PROBE)
    .useValue({ canProbe: () => true, probe: () => Promise.reject(new Error('unexpected probe')) })
    .compile();
  try {
    const vault = module.get(CarrierVault);
    const canService = module.get<CanService>(CAN_SERVICE_TEST);
    const { service } = harness(vault, canService);
    const body = {
      carrier_code: 'GHN',
      alias: 'Kho chính',
      permission_profile: 'OBSERVE',
      environment: 'sandbox',
      scope: { shop_id: actor.merchantId, warehouse_id: null },
      external_account_ref: '12345',
      credential: { token: 'synthetic-token-value' },
    };
    const connect = service.connect(actor, body, randomUUID(), randomUUID());
    await assert.rejects(connect, rejectsWith(503, 'CARRIER_VERIFICATION_UNAVAILABLE'));
  } finally {
    await module.close();
    if (saved !== undefined) process.env.CARRIER_VAULT_KEY = saved;
  }
});

test('AC-CAR-02-05 (D1/D14) under one ready GHN consumer, GHTK connect is 503 while GHN is 202', async () => {
  const providers = Reflect.getMetadata('providers', CarrierAccountsModule) as Array<{
    provide?: unknown;
    useFactory?: (...deps: never[]) => unknown;
  }>;
  const vault = new CarrierVault(randomBytes(32));
  const probe = { canProbe: () => true, probe: () => Promise.reject(new Error('no network')) };
  const consumer = new ConnectQueueConsumer(
    {} as PrismaService,
    vault,
    probe,
    {} as CapabilityRegistry
  );
  const factory = providers.find((p) => p.provide === CAN_SERVICE_TEST)!.useFactory!;
  const canService = (factory as (c: ConnectQueueConsumer) => CanService)(consumer);
  const request = (carrier_code: string, external_account_ref: string | null) => ({
    carrier_code,
    alias: 'Kho chính',
    permission_profile: 'OBSERVE',
    environment: 'sandbox',
    scope: { shop_id: actor.merchantId, warehouse_id: null },
    external_account_ref,
    credential: { token: 'synthetic-token-value' },
  });
  // The consumer claims GHN only: a GHTK account would stay TESTING forever, so nothing is saved.
  const ghtk = harness(vault, canService);
  await assert.rejects(
    ghtk.service.connect(actor, request('GHTK', null), randomUUID(), randomUUID()),
    rejectsWith(503, 'CARRIER_VERIFICATION_UNAVAILABLE')
  );
  assert.deepEqual(ghtk.writes, []);
  const ghn = harness(vault, canService);
  await ghn.service.connect(actor, request('GHN', '12345'), randomUUID(), randomUUID());
  const [, account] = ghn.writes.find(([table]) => table === 'account')!;
  assert.equal(account.status, 'TESTING');
  assert.ok(ghn.writes.some(([table]) => table === 'request'));
});

test('AC-CAR-02-07 (D11) an older client without the new fields gets 400 listing all of them', async () => {
  const { service } = harness(new CarrierVault(), () => true);
  const old = {
    carrier_code: 'GHN',
    alias: 'Kho chính',
    permission_profile: 'OBSERVE',
    credential: { token: 'synthetic-token-value' },
  };
  await assert.rejects(service.connect(actor, old, undefined, randomUUID()), (err) => {
    assert.ok(rejectsWith(400, 'VALIDATION_ERROR')(err));
    const fields = (err as CanonicalApiException).fields?.map((f) => f.field);
    assert.deepEqual(fields, ['Idempotency-Key', 'environment', 'scope', 'external_account_ref']);
    return true;
  });
});

const CONNECT = 'iam:connect_observe_token';
function body(overrides: Record<string, unknown> = {}) {
  return {
    carrier_code: 'GHN',
    alias: 'Kho chính',
    permission_profile: 'OBSERVE',
    environment: 'sandbox',
    scope: { shop_id: actor.merchantId, warehouse_id: null },
    external_account_ref: '12345',
    credential: { token: 'synthetic-token-value' },
    ...overrides,
  };
}
const connect = (h: ReturnType<typeof harness>, b: unknown) =>
  h.service.connect(actor, b, randomUUID(), randomUUID());

test('live Viettel Post connect binds the numeric inventory and seals the shop token', async () => {
  const h = harness(
    new CarrierVault(randomBytes(32)),
    (carrier, env) => carrier === 'VIETTEL_POST' && env === 'sandbox',
    undefined,
    undefined,
    { live: true }
  );
  const token = randomUUID();
  await connect(h, body({ carrier_code: 'VTP', credential: { token } }));
  const account = h.writes.find(([table]) => table === 'account')![1];
  assert.equal(account.carrier_code, 'VIETTEL_POST');
  assert.equal(account.external_account_ref, '12345');
  assert.ok(!JSON.stringify(h.writes).includes(token));
});

const BOTH_PERMS = new Set([CONNECT, 'iam:grant_action_permission']);
const FRESH_MFA: HarnessOpts = { authAssurance: 'MFA', mfaVerifiedAt: new Date() };
const STALE_MFA: HarnessOpts = {
  authAssurance: 'MFA',
  mfaVerifiedAt: new Date(Date.now() - 31 * 60 * 1000),
};

test('AC-CAR-02-06 (D23) ACTION connect rejects missing permission and non-CAR-03 roles before writes', async () => {
  const vault = new CarrierVault(randomBytes(32));
  const action = body({ permission_profile: 'ACTION' });

  // No ACTION permission (even with fresh MFA) -> 403 FORBIDDEN, zero writes.
  const noPerm = harness(vault, () => true, new Set([CONNECT]), undefined, FRESH_MFA);
  await assert.rejects(connect(noPerm, action), rejectsWith(403, 'FORBIDDEN'));
  assert.deepEqual(noPerm.writes, []);
  assert.equal(noPerm.deniedAudits.length, 1);

  // Non-CAR-03 role or invalid delegation (even with BOTH_PERMS + fresh MFA) -> 403 FORBIDDEN.
  for (const deniedRole of [
    { ...FRESH_MFA, role: 'WAREHOUSE' as const, customRoleId: randomUUID() },
    { ...FRESH_MFA, role: 'OWNER' as const, customRoleId: randomUUID() },
    { ...FRESH_MFA, role: 'OPS_CSKH' as const },
    {
      ...FRESH_MFA,
      role: 'OPS_CSKH' as const,
      customRoleId: randomUUID(),
      warehouse_scopes: [],
    },
    {
      ...FRESH_MFA,
      role: 'OPS_CSKH' as const,
      customRoleId: randomUUID(),
      carrier_account_scopes: [],
    },
  ]) {
    const h = harness(vault, () => true, BOTH_PERMS, undefined, deniedRole);
    await assert.rejects(connect(h, action), rejectsWith(403, 'FORBIDDEN'));
    assert.deepEqual(h.writes, []);
  }
});

test('AC-CAR-02-06 (D23) ACTION connect rejects missing or stale MFA before any write', async () => {
  const vault = new CarrierVault(randomBytes(32));
  for (const stale of [
    { authAssurance: 'PASSWORD' as const, mfaVerifiedAt: null },
    STALE_MFA,
    { role: 'OPS_CSKH' as const, customRoleId: randomUUID(), authAssurance: 'PASSWORD' as const },
  ]) {
    const h = harness(vault, () => true, BOTH_PERMS, undefined, stale);
    await assert.rejects(
      connect(h, body({ permission_profile: 'ACTION' })),
      rejectsWith(403, 'MFA_FRESH_AUTH_REQUIRED')
    );
    assert.deepEqual(h.writes, []);
    assert.equal(h.deniedAudits.length, 1);
    assert.equal(
      (h.deniedAudits[0].new_value as Record<string, unknown>).outcome,
      'MFA_FRESH_AUTH_REQUIRED'
    );
  }
});

test('AC-CAR-02-06 (D23) ACTION connect succeeds for fresh authorized OWNER and delegated OPS_CSKH; OBSERVE and unconfigured stay truthful', async () => {
  const vault = new CarrierVault(randomBytes(32));
  const action = body({ permission_profile: 'ACTION' });

  // Positive same-tenant fresh authorized cases: built-in OWNER and active delegated OPS_CSKH.
  for (const allowed of [
    FRESH_MFA,
    { ...FRESH_MFA, role: 'OPS_CSKH' as const, customRoleId: randomUUID() },
  ]) {
    const granted = harness(vault, () => true, BOTH_PERMS, undefined, allowed);
    const accepted = await connect(granted, action);
    assert.equal(accepted.status, 'PENDING');
    const [, account] = granted.writes.find(([table]) => table === 'account')!;
    assert.equal(account.permission_profile, 'ACTION');
    assert.equal(account.tier, 'L0_OBSERVE');
    assert.equal(account.status, 'TESTING');
    assert.ok(granted.writes.some(([table]) => table === 'version'));
    assert.ok(granted.writes.some(([table]) => table === 'request'));
    assert.ok(granted.writes.some(([table]) => table === 'audit'));
  }

  // OBSERVE remains unaffected (succeeds without fresh MFA or grant_action_permission).
  const observe = harness(vault, () => true, new Set([CONNECT]), undefined, {
    authAssurance: 'PASSWORD',
    mfaVerifiedAt: null,
  });
  const obsAccepted = await connect(observe, body({ permission_profile: 'OBSERVE' }));
  assert.equal(obsAccepted.status, 'PENDING');

  // Unconfigured/nonconsumed carrier stays truthful (503, zero writes) even for fresh ACTION.
  const ghtkAction = harness(
    vault,
    (carrier, env) => carrier === 'GHN' && env === 'sandbox',
    BOTH_PERMS,
    undefined,
    FRESH_MFA
  );
  await assert.rejects(
    connect(
      ghtkAction,
      body({ carrier_code: 'GHTK', external_account_ref: null, permission_profile: 'ACTION' })
    ),
    rejectsWith(503, 'CARRIER_VERIFICATION_UNAVAILABLE')
  );
  assert.deepEqual(ghtkAction.writes, []);
});

test('AC-CAR-02-07 GHTK keeps a pending reference; each carrier enforces its own reference', async () => {
  const h = harness(new CarrierVault(randomBytes(32)), () => true);
  await connect(h, body({ carrier_code: 'GHTK', external_account_ref: null }));
  const [, account] = h.writes.find(([table]) => table === 'account')!;
  assert.equal(account.carrier_code, 'GHTK');
  assert.equal(account.external_account_ref, null);
  for (const bad of [
    { carrier_code: 'GHTK', external_account_ref: '12345' },
    { carrier_code: 'GHN', external_account_ref: null },
  ]) {
    await assert.rejects(connect(h, body(bad)), (err) => {
      assert.ok(rejectsWith(400, 'VALIDATION_ERROR')(err));
      assert.deepEqual(
        (err as CanonicalApiException).fields?.map((f) => f.field),
        ['external_account_ref']
      );
      return true;
    });
  }
});

test('AC-CAR-02-08 partner aliases need confirmation without reading the credential', async () => {
  const h = harness(new CarrierVault(randomBytes(32)), () => true);
  for (const carrier_code of ['VIETTEL_POST', 'VTP', 'JT', 'JT_EXPRESS']) {
    const partner = {
      ...body({ carrier_code }),
      get credential(): never {
        throw new Error('credential read');
      },
    };
    await assert.rejects(connect(h, partner), (err) => {
      assert.ok(rejectsWith(409, 'PARTNER_CONFIRMATION_REQUIRED')(err));
      assert.ok((err as CanonicalApiException).next_action);
      return true;
    });
  }
  for (const carrier_code of ['ghn', 'constructor', 'VNPOST']) {
    await assert.rejects(connect(h, body({ carrier_code })), rejectsWith(400, 'VALIDATION_ERROR'));
  }
  assert.deepEqual(h.writes, []);
});

test('AC-CAR-02-04 a lost unique race is retried once on a fresh RepeatableRead snapshot', async () => {
  const h = harness(new CarrierVault(randomBytes(32)), () => true);
  const real = h.db.$transaction;
  let attempts = 0;
  h.db.$transaction = async (fn, opts) => {
    attempts += 1;
    if (attempts === 1) {
      throw new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: Prisma.prismaVersion.client,
      });
    }
    return real(fn, opts);
  };
  const accepted = await connect(h, body());
  assert.equal(accepted.status, 'PENDING');
  assert.equal(attempts, 2);
  assert.deepEqual(h.calls, ['tx:RepeatableRead', 'session', 'grants']);
});

test('AC-RBAC-01-F1-04 a failed authorization read is not reported as an unknown outcome', async () => {
  const h = harness(
    new CarrierVault(),
    () => true,
    undefined,
    async () => {
      throw new TypeError('unexpected row shape');
    }
  );
  await assert.rejects(connect(h, body()), (err) => {
    assert.ok(rejectsWith(500, 'INTERNAL_ERROR')(err));
    const e = err as CanonicalApiException;
    assert.equal(e.retryable, false);
    assert.equal(e.next_action, undefined);
    assert.ok(!e.message.includes('Idempotency-Key'));
    return true;
  });
  assert.deepEqual(h.writes, []);
});

test('AC-CAR-02-04 (D19) a command accepted by A1 replays an identical retry; a changed body is 409', async () => {
  const vault = new CarrierVault(randomBytes(32));
  // A decomposed alias with a trailing space: A1 fingerprinted it trimmed but not NFC-normalized.
  const alias = 'Kho chính ';
  const a1Intent = {
    alias: alias.trim(),
    environment: 'sandbox',
    external_account_ref: '12345',
    shop_id: actor.merchantId,
    warehouse_id: null,
    token: 'synthetic-token-value',
  };
  const prior = {
    id: randomUUID(),
    account_id: randomUUID(),
    fingerprint: vault.fingerprint(actor.merchantId, JSON.stringify(a1Intent)),
  };
  const h = harness(vault, () => true);
  const findUnique = async () => prior;
  const tx = await h.db.$transaction(async (client) => client);
  (tx as { carrierTestRequest: { findUnique: unknown } }).carrierTestRequest.findUnique =
    findUnique;
  const key = randomUUID();
  const retry = (b: unknown) => h.service.connect(actor, b, key, randomUUID());
  assert.deepEqual(await retry(body({ alias })), {
    command_id: prior.id,
    resource_id: prior.account_id,
    status: 'PENDING',
  });
  for (const changed of [
    body({ alias, credential: { token: 'other-synthetic-token' } }),
    body({ alias, permission_profile: 'ACTION' }),
  ]) {
    const granted = harness(vault, () => true, BOTH_PERMS, undefined, FRESH_MFA);
    const t = await granted.db.$transaction(async (client) => client);
    (t as { carrierTestRequest: { findUnique: unknown } }).carrierTestRequest.findUnique =
      findUnique;
    await assert.rejects(
      granted.service.connect(actor, changed, key, randomUUID()),
      rejectsWith(409, 'IDEMPOTENCY_CONFLICT')
    );
    assert.deepEqual(granted.writes, []);
  }
  assert.deepEqual(h.writes, []);
});

test('AC-CAR-02-04 (D19) an A1 alias that NFC expands past 128 replays, but no new command takes it', async () => {
  const vault = new CarrierVault(randomBytes(32));
  // 65 x U+0344: 65 UTF-16 units under A1's limit, 130 code points once NFC-normalized.
  const alias = '̈́'.repeat(65);
  assert.equal(alias.normalize('NFC').length, 130);
  const a1Intent = {
    alias,
    environment: 'sandbox',
    external_account_ref: '12345',
    shop_id: actor.merchantId,
    warehouse_id: null,
    token: 'synthetic-token-value',
  };
  const stored = {
    id: randomUUID(),
    account_id: randomUUID(),
    fingerprint: vault.fingerprint(actor.merchantId, JSON.stringify(a1Intent)),
  };
  const withPrior = async (h: ReturnType<typeof harness>, prior: typeof stored | null) => {
    const tx = await h.db.$transaction(async (client) => client);
    (tx as { carrierTestRequest: { findUnique: unknown } }).carrierTestRequest.findUnique =
      async () => prior;
    return h;
  };
  const key = randomUUID();
  const replayed = await withPrior(
    harness(vault, () => true),
    stored
  );
  assert.deepEqual(await replayed.service.connect(actor, body({ alias }), key, randomUUID()), {
    command_id: stored.id,
    resource_id: stored.account_id,
    status: 'PENDING',
  });
  assert.deepEqual(replayed.writes, []);
  const fresh = await withPrior(
    harness(vault, () => true),
    null
  );
  const action = await withPrior(
    harness(vault, () => true, BOTH_PERMS, undefined, FRESH_MFA),
    stored
  );
  for (const [h, b] of [
    [fresh, body({ alias })],
    [action, body({ alias, permission_profile: 'ACTION' })],
  ] as const) {
    await assert.rejects(h.service.connect(actor, b, key, randomUUID()), (err) => {
      assert.ok(rejectsWith(400, 'VALIDATION_ERROR')(err));
      assert.deepEqual(
        (err as CanonicalApiException).fields?.map((f) => f.field),
        ['alias']
      );
      return true;
    });
    assert.deepEqual(h.writes, []);
  }
});
