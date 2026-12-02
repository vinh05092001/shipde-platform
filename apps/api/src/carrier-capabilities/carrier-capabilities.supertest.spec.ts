import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { CapabilityEvidenceInput, CapabilityRegistry } from './capability-registry';
import type { CarrierCapabilitiesService } from './carrier-capabilities.service';

const tenants: string[] = [];
const route = '/api/v1/carrier-capabilities';
let app: INestApplication;
let db: PrismaService;
let registry: CapabilityRegistry;
let service: CarrierCapabilitiesService;

before(async () => {
  const ciDatabaseUrl =
    process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || ciDatabaseUrl;
  if (!url)
    throw new Error(
      '[FAIL_CLOSED] DATABASE_URL must be explicitly injected for capability Supertests.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CapabilityRegistry } = await import('./capability-registry.js');
  const { CarrierCapabilitiesService } = await import('./carrier-capabilities.service.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  registry = app.get(CapabilityRegistry);
  service = app.get(CarrierCapabilitiesService);
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
  }
});

async function login(
  merchant_id: string,
  role: RoleEnum = 'OWNER',
  extra: { expired?: boolean; custom_role_id?: string; carrier_account_scopes?: string[] } = {}
) {
  const { expired, ...grants } = extra;
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Capability test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      ...grants,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant_id, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + (expired ? -1000 : 3600000)),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}
async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Capability test', code: id } });
  return { id, owner: await login(id) };
}
async function account(merchant_id: string, environment: string | null = 'sandbox') {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: randomUUID(),
      status: 'TESTING',
      environment,
    },
  });
  return row.id;
}
function evidence(
  merchant_id: string,
  account_id: string,
  patch: Partial<CapabilityEvidenceInput> = {}
) {
  return registry.record({
    merchant_id,
    account_id,
    environment: 'sandbox',
    capability: 'QUOTE',
    support: 'SUPPORTED',
    evidence_level: 'VERIFIED_PARTNER',
    source: 'CARRIER_CALL',
    source_ref: 'cmd-' + randomUUID(),
    observed_at: new Date(),
    ...patch,
  });
}
function list(token: string, query = '') {
  return request(app.getHttpServer())
    .get(route + query)
    .set('Authorization', 'Bearer ' + token);
}
type Capability = Record<string, unknown> & { capability: string };
type Row = { carrier_account_id: string; environment: string; capabilities: Capability[] };
const capability = (row: Row, code: string) => row.capabilities.find((c) => c.capability === code);

test('AC-CAR-06-01 owner reads recorded evidence over catalog defaults per account and environment', async () => {
  const s = await shop();
  const [tested, untouched, production] = [
    await account(s.id),
    await account(s.id),
    await account(s.id, 'production'),
  ];
  await account(s.id, null);
  const observed = new Date(Date.now() - 60000);
  await evidence(s.id, tested, { observed_at: observed, source_ref: 'cmd-quote' });
  const probe = { capability: 'AUTHENTICATE', source: 'CONNECTION_TEST' } as const;
  await evidence(s.id, tested, probe);

  const res = await list(s.owner).expect(200);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual([res.body.meta.page, res.body.meta.page_size], [1, 50]);
  const rows = new Map((res.body.data as Row[]).map((r) => [r.carrier_account_id, r]));
  assert.deepEqual([...rows.keys()].sort(), [tested, untouched, production].sort());
  const t = rows.get(tested) as Row;
  assert.deepEqual(capability(t, 'QUOTE'), {
    capability: 'QUOTE',
    support: 'SUPPORTED',
    evidence_level: 'VERIFIED_PARTNER',
    source: 'CARRIER_CALL',
    source_ref: 'cmd-quote',
    observed_at: observed.toISOString(),
    verified_for_account: true,
  });
  assert.equal(capability(t, 'AUTHENTICATE')?.source, 'CONNECTION_TEST');
  assert.equal(capability(t, 'CREATE')?.source, 'CATALOG_DEFAULT');
  for (const id of [untouched, production]) {
    const r = rows.get(id) as Row;
    assert.equal(r.capabilities.length, 17);
    assert.ok(
      r.capabilities.every((c) => c.source === 'CATALOG_DEFAULT' && c.observed_at === null)
    );
  }
  assert.equal((rows.get(production) as Row).environment, 'production');
  assert.ok(!JSON.stringify(res.body).includes('encrypted_credentials'));
});

test('AC-CAR-06-02 tenant, account scope and session rules apply to every read', async () => {
  const a = await shop(),
    b = await shop();
  const [mine, other] = [await account(a.id), await account(a.id)];
  await evidence(a.id, mine);
  await evidence(a.id, other);
  assert.deepEqual((await list(b.owner).expect(200)).body.data, []);
  const own = await account(b.id);
  const foreign = (await list(b.owner).expect(200)).body.data as Row[];
  assert.deepEqual(
    foreign.map((r) => r.carrier_account_id),
    [own]
  );
  assert.ok(foreign[0].capabilities.every((c) => c.source === 'CATALOG_DEFAULT'));

  const role = await db.role.create({
    data: {
      merchant_id: a.id,
      name: 'Capability delegate ' + randomUUID(),
      permissions: { create: [{ permission: { connect: { code: 'iam:connect_observe_token' } } }] },
    },
  });
  const scoped = { custom_role_id: role.id, carrier_account_scopes: [mine] };
  const delegate = await login(a.id, 'OPS_CSKH', scoped);
  const rows = (await list(delegate).expect(200)).body.data as Row[];
  assert.deepEqual(
    rows.map((r) => r.carrier_account_id),
    [mine]
  );
  const empty = await login(a.id, 'OPS_CSKH', { ...scoped, carrier_account_scopes: [] });
  assert.deepEqual((await list(empty).expect(200)).body.data, []);

  const denied = await login(a.id, 'OPS_CSKH');
  const admin = await login(a.id, 'PLATFORM_ADMIN');
  const expired = await login(a.id, 'OWNER', { expired: true });
  for (const [token, status] of [
    [denied, 403],
    [admin, 403],
    [expired, 401],
  ] as const) {
    const res = await list(token).expect(status);
    assert.equal(res.body.data, undefined);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  }
  const invalid = await list(a.owner, '?page_size=0').expect(400);
  assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
  assert.equal(invalid.body.meta.correlation_id, invalid.headers['x-correlation-id']);
});

test('AC-CAR-06-05 evidence is bound to the owning tenant and environment and never goes back in time', async (t) => {
  const a = await shop(),
    b = await shop();
  const mine = await account(a.id);
  const now = Date.now();
  assert.equal(await evidence(a.id, mine, { observed_at: new Date(now) }), 'RECORDED');
  const older = { support: 'UNSUPPORTED', observed_at: new Date(now - 60000) } as const;
  assert.equal(await evidence(a.id, mine, older), 'STALE');
  await assert.rejects(evidence(b.id, mine), /Invalid capability evidence: account/);
  await assert.rejects(
    evidence(a.id, mine, { environment: 'production' }),
    /Invalid capability evidence: account/
  );
  const where = { merchant_id: a.id, account_id: mine };
  const rows = await db.carrierCapabilityEvidence.findMany({ where });
  assert.deepEqual(
    rows.map((r) => [r.environment, r.capability, r.support]),
    [['sandbox', 'QUOTE', 'SUPPORTED']]
  );
  assert.equal(await db.carrierCapabilityEvidence.count({ where: { merchant_id: b.id } }), 0);

  // A non-HTTP failure still answers with the canonical envelope and correlation id.
  const spy = t.mock.method(service, 'list', async () => {
    throw new Error('database password=hunter2');
  });
  try {
    const res = await list(a.owner).expect(500);
    assert.equal(res.body.error.code, 'INTERNAL_ERROR');
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.ok(!JSON.stringify(res.body).includes('hunter2'));
  } finally {
    spy.mock.restore();
  }
});
