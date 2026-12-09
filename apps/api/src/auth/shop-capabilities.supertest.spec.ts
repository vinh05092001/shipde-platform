import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from './token.util';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * FEAT-ADM-06 D4: each catalog capability is enforced at its module's service entry with 403
 * CAPABILITY_DISABLED, reads stay open, other shops are unaffected and an expiring override
 * lapses back to the default.
 */
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let otherOwner: string;
let admin: string;
const adminUsers: string[] = [];

async function session(merchant: string | null, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Capability fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
  if (!merchant) adminUsers.push(user.id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant ?? undefined, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: user.id,
      merchant_id: merchant,
      device_id: 'capability-fixture',
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      expires_at: new Date(Date.now() + 3600000),
      ...(merchant === null && role === 'PLATFORM_ADMIN'
        ? { auth_assurance: 'MFA', mfa_verified_at: new Date() }
        : {}),
    },
  });
  return token;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const http = () => request(app.getHttpServer());

function setCapability(
  capability: string,
  enabled: boolean,
  expected_version: number,
  effective_until?: string
) {
  return http()
    .put(`/api/v1/admin/shops/${shop}/entitlements/${capability}`)
    .set(auth(admin))
    .send({
      enabled,
      expected_version,
      reason: 'PLATFORM_REVIEW',
      note: 'test',
      ...(effective_until ? { effective_until } : {}),
    });
}

function disabled(res: request.Response, capability: string) {
  assert.equal(res.status, 403, `${capability}: ${res.text}`);
  assert.equal(res.body.error.code, 'CAPABILITY_DISABLED');
  assert.equal(res.body.error.capability, capability);
}

/** One representative write per capability; each answers something other than 403 when open. */
const writes: Record<string, (token: string) => request.Test> = {
  COD_BANK_RECONCILIATION: (token) =>
    http().post(`/api/v1/bank-statements/imports/${randomUUID()}/exact-matches`).set(auth(token)),
  AUTO_ROUTING: (token) =>
    http().patch('/api/v1/shops/profile').set(auth(token)).send({ auto_routing_enabled: true }),
  BULK_IMPORT: (token) =>
    http()
      .post('/api/v1/shipment-drafts/bulk-create')
      .set(auth(token))
      .set('Idempotency-Key', `cap-${randomUUID()}`)
      .send({ rows: [{ draft_id: randomUUID(), version: 1, carrier_account_id: randomUUID() }] }),
  DATA_EXPORT: (token) =>
    http().post('/api/v1/exports').set(auth(token)).send({ resource: 'users', format: 'csv' }),
  CLAIMS: (token) =>
    http()
      .post(`/api/v1/claims/${randomUUID()}/submit`)
      .set(auth(token))
      .set('Idempotency-Key', `cap-${randomUUID()}`)
      .send({ confirm: true }),
};

/** Reads that must stay open whatever the capability says, with the status each answers. */
const reads: Record<string, [string, number]> = {
  COD_BANK_RECONCILIATION: ['/api/v1/bank-statements/imports', 200],
  BULK_IMPORT: ['/api/v1/imports', 200],
  DATA_EXPORT: ['/api/v1/exports', 200],
  // Reading a claim is never gated: an unknown claim is the ordinary 404, not 403.
  CLAIMS: [`/api/v1/claims/${randomUUID()}/tracking-events`, 404],
};

before(async () => {
  const url =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Shop capability Supertests require a PostgreSQL URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Capability shop' })),
  });
  owner = await session(shop, 'OWNER');
  otherOwner = await session(other, 'OWNER');
  admin = await session(null, 'PLATFORM_ADMIN');
});

after(async () => {
  try {
    if (db) {
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
      await db.deviceSession.deleteMany({ where: { user_id: { in: adminUsers } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('FEAT-ADM-06 every capability is on by default and /me reports the catalog', async () => {
  const list = await http().get(`/api/v1/admin/shops/${shop}/entitlements`).set(auth(admin));
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(
    list.body.data.capabilities.map((c: { capability_id: string; enabled: boolean }) => [
      c.capability_id,
      c.enabled,
    ]),
    [
      ['CARRIER_PERFORMANCE_READ', true],
      ['COD_BANK_RECONCILIATION', true],
      ['AUTO_ROUTING', true],
      ['BULK_IMPORT', true],
      ['DATA_EXPORT', true],
      ['CLAIMS', true],
    ]
  );
  const me = await http().get('/api/v1/me').set(auth(owner));
  assert.equal(me.status, 200, me.text);
  assert.equal(me.body.data.capabilities.DATA_EXPORT, true);
  assert.equal(me.body.data.capabilities.CLAIMS, true);
  // While open, no representative write is refused for its capability.
  for (const [capability, write] of Object.entries(writes)) {
    const res = await write(owner);
    assert.notEqual(res.body?.error?.code, 'CAPABILITY_DISABLED', `${capability}: ${res.text}`);
  }
});

test('FEAT-ADM-06 a disabled capability refuses its writes, keeps reads and spares other shops', async () => {
  for (const capability of Object.keys(writes)) {
    const res = await setCapability(capability, false, 0);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.data.capability.enabled, false);
  }
  const me = await http().get('/api/v1/me').set(auth(owner));
  for (const capability of Object.keys(writes))
    assert.equal(me.body.data.capabilities[capability], false, capability);
  assert.equal(me.body.data.capabilities.CARRIER_PERFORMANCE_READ, true);

  for (const [capability, write] of Object.entries(writes))
    disabled(await write(owner), capability);
  disabled(
    await http()
      .post('/api/v1/shipping-options/routing-decision')
      .set(auth(owner))
      .send({
        origin: { province_code: '79', district_code: '760', ward_code: '26734' },
        destination: { province_code: '01', district_code: '001', ward_code: '00001' },
        parcel: { weight_gram: 500, declared_value_vnd: 200000 },
        cod_amount_vnd: 150000,
      }),
    'AUTO_ROUTING'
  );
  disabled(
    await http().post('/api/v1/shipping-options/routing-policy').set(auth(owner)).send({
      expected_version: 0,
      enabled: true,
      strategy: 'FASTEST',
    }),
    'AUTO_ROUTING'
  );
  // Turning automatic routing off is always allowed.
  const off = await http()
    .patch('/api/v1/shops/profile')
    .set(auth(owner))
    .send({ auto_routing_enabled: false });
  assert.equal(off.status, 200, off.text);
  for (const [capability, [path, status]] of Object.entries(reads)) {
    const res = await http().get(path).set(auth(owner));
    assert.equal(res.status, status, `${capability} read ${path}: ${res.text}`);
  }
  for (const [capability, write] of Object.entries(writes)) {
    const res = await write(otherOwner);
    assert.notEqual(res.body?.error?.code, 'CAPABILITY_DISABLED', `${capability}: ${res.text}`);
  }
});

test('FEAT-ADM-06 an override with effective_until lapses back to the default', async () => {
  // DATA_EXPORT is at version 1 (disabled) from the previous test.
  const until = new Date(Date.now() + 3600_000).toISOString();
  const res = await setCapability('DATA_EXPORT', false, 1, until);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.data.capability.override.effective_until, until);
  disabled(await writes.DATA_EXPORT(owner), 'DATA_EXPORT');
  await db.shopEntitlement.update({
    where: { merchant_id_capability_id: { merchant_id: shop, capability_id: 'DATA_EXPORT' } },
    data: { effective_until: new Date(Date.now() - 1000) },
  });
  const created = await writes.DATA_EXPORT(owner);
  assert.equal(created.status, 201, created.text);
  const list = await http().get(`/api/v1/admin/shops/${shop}/entitlements`).set(auth(admin));
  const state = list.body.data.capabilities.find(
    (c: { capability_id: string }) => c.capability_id === 'DATA_EXPORT'
  );
  assert.deepEqual([state.enabled, state.source, state.override.lapsed], [true, 'default', true]);
});
