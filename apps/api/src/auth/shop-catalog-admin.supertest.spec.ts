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

/** FEAT-ADM-06 admin catalog and limits API on PostgreSQL. */
const shop = randomUUID();
const other = randomUUID();
const stepUpShop = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let admin: string;
let owner: string;

/** A shopless PLATFORM_ADMIN gets an MFA session verified now, unless `mfaAgeMs` says otherwise. */
async function session(merchant: string | null, role: RoleEnum, mfaAgeMs: number | null = 0) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Catalog fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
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
      device_id: 'catalog-fixture',
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      expires_at: new Date(Date.now() + 3600000),
      ...(merchant === null && role === 'PLATFORM_ADMIN' && mfaAgeMs !== null
        ? { auth_assurance: 'MFA', mfa_verified_at: new Date(Date.now() - mfaAgeMs) }
        : {}),
      last_active_at: new Date(),
      status: 'ACTIVE',
    },
  });
  return token;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const base = (id = shop) => `/api/v1/admin/shops/${id}`;
const http = () => request(app.getHttpServer());
const change = (extra: Record<string, unknown> = {}) => ({
  enabled: false,
  expected_version: 0,
  reason: 'PLATFORM_REVIEW',
  note: 'Kiểm tra danh mục',
  ...extra,
});
const limitsBody = (expected_version: number, limits: Record<string, number | null>) => ({
  expected_version,
  reason: 'SHOP_REQUEST',
  note: 'Gói thử nghiệm',
  limits: {
    max_active_users: null,
    max_warehouses: null,
    max_branches: null,
    max_carrier_accounts: null,
    ...limits,
  },
});

before(async () => {
  const url =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!url || !parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Shop catalog Supertests require a PostgreSQL URL.');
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
    data: [shop, other, stepUpShop].map((id) => ({ id, code: id, name: 'Catalog shop' })),
  });
  admin = await session(null, 'PLATFORM_ADMIN');
  owner = await session(shop, 'OWNER');
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other, stepUpShop] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('D3/D4 the catalog lists six capabilities, all on by default, for every shop', async () => {
  const res = await http().get(`${base()}/entitlements`).set(auth(admin));
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.body.data.merchant_id, shop);
  assert.deepEqual(
    res.body.data.capabilities.map((c: Record<string, unknown>) => [
      c.capability_id,
      c.enabled,
      c.source,
      c.version,
    ]),
    [
      ['CARRIER_PERFORMANCE_READ', true, 'default', 0],
      ['COD_BANK_RECONCILIATION', true, 'default', 0],
      ['AUTO_ROUTING', true, 'default', 0],
      ['BULK_IMPORT', true, 'default', 0],
      ['DATA_EXPORT', true, 'default', 0],
      ['CLAIMS', true, 'default', 0],
    ]
  );
});

test('L7 capability and limit changes need MFA verified in the last 30 minutes; nothing is written otherwise', async () => {
  const at = base(stepUpShop);
  const minute = 60 * 1000;
  const stale = await session(null, 'PLATFORM_ADMIN', 31 * minute);
  const noMfa = await session(null, 'PLATFORM_ADMIN', null);
  const fresh = await session(null, 'PLATFORM_ADMIN', 29 * minute);
  const writes = [
    [`${at}/entitlements/DATA_EXPORT`, change()],
    [
      `${at}/entitlements/carrier-performance`,
      { enabled: false, expected_version: 0, reason: 'PLATFORM_REVIEW' },
    ],
    [`${at}/limits`, limitsBody(0, { max_warehouses: 1 })],
    // The body is not read before the refusal.
    [`${at}/limits`, {}],
  ] as const;
  const written = async () => ({
    grants: await db.shopEntitlement.count({ where: { merchant_id: stepUpShop } }),
    limits: await db.shopLimit.count({ where: { merchant_id: stepUpShop } }),
    audits: await db.auditLog.count({ where: { entity_id: stepUpShop } }),
  });
  for (const [path, body] of writes) {
    const refused = await http().put(path).set(auth(stale)).send(body);
    assert.equal(refused.status, 403, refused.text);
    assert.equal(refused.body.error.code, 'MFA_FRESH_AUTH_REQUIRED');
    // No MFA at all keeps the guard's MFA_REQUIRED answer.
    const none = await http().put(path).set(auth(noMfa)).send(body);
    assert.equal(none.status, 403, none.text);
    assert.equal(none.body.error.code, 'MFA_REQUIRED');
  }
  assert.deepEqual(await written(), { grants: 0, limits: 0, audits: 0 });
  // Reads keep the MFA-session rule only.
  for (const path of ['entitlements', 'limits', 'entitlements/carrier-performance'])
    assert.equal((await http().get(`${at}/${path}`).set(auth(stale))).status, 200, path);

  const capability = await http()
    .put(`${at}/entitlements/DATA_EXPORT`)
    .set(auth(fresh))
    .send(change());
  assert.equal(capability.status, 200, capability.text);
  assert.equal(capability.body.data.capability.version, 1);
  const limits = await http()
    .put(`${at}/limits`)
    .set(auth(fresh))
    .send(limitsBody(0, { max_warehouses: 1 }));
  assert.equal(limits.status, 200, limits.text);
  assert.equal(limits.body.data.version, 1);
  assert.deepEqual(await written(), { grants: 1, limits: 1, audits: 2 });
});

test('D2 tenants are refused; bad input is 400; unknown capability 404; unknown shop 404', async () => {
  assert.equal((await http().get(`${base()}/entitlements`)).status, 401);
  for (const path of ['entitlements', 'limits']) {
    assert.equal((await http().get(`${base()}/${path}`).set(auth(owner))).status, 403);
  }
  assert.equal(
    (await http().put(`${base()}/entitlements/CLAIMS`).set(auth(owner)).send(change())).status,
    403
  );
  assert.equal(
    (await http().put(`${base()}/limits`).set(auth(owner)).send(limitsBody(0, {}))).status,
    403
  );
  for (const bad of [
    change({ note: '' }),
    change({ reason: 'OTHER' }),
    change({ effective_until: '2000-01-01T00:00:00Z' }),
    change({ extra: true }),
  ]) {
    const res = await http().put(`${base()}/entitlements/CLAIMS`).set(auth(admin)).send(bad);
    assert.equal(res.status, 400, res.text);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
  const huge = await http()
    .put(`${base()}/entitlements/CLAIMS`)
    .set(auth(admin))
    .send(change({ note: 'x'.repeat(5000) }));
  assert.ok([400, 413].includes(huge.status), huge.text);
  assert.equal(
    (await http().put(`${base()}/entitlements/NOPE`).set(auth(admin)).send(change())).status,
    404
  );
  assert.equal(
    (
      await http()
        .get(`${base(randomUUID())}/entitlements`)
        .set(auth(admin))
    ).status,
    404
  );
  assert.equal(
    (
      await http()
        .get(`${base(randomUUID())}/limits`)
        .set(auth(admin))
    ).status,
    404
  );
});

test('D4 an override with expiry applies, audits immutably, conflicts when stale and lapses', async () => {
  const until = new Date(Date.now() + 3600 * 1000).toISOString();
  const [first, second] = await Promise.all([
    http()
      .put(`${base()}/entitlements/DATA_EXPORT`)
      .set(auth(admin))
      .send(change({ effective_until: until })),
    http()
      .put(`${base()}/entitlements/DATA_EXPORT`)
      .set(auth(admin))
      .send(change({ effective_until: until })),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const ok = first.status === 200 ? first : second;
  assert.equal(ok.body.data.capability.enabled, false);
  assert.equal(ok.body.data.capability.version, 1);
  assert.equal(ok.body.data.capability.override.effective_until, until);
  const me = await http().get('/api/v1/me').set(auth(owner));
  assert.equal(me.status, 200, me.text);
  assert.equal(me.body.data.capabilities.DATA_EXPORT, false);
  assert.equal(me.body.data.capabilities.CLAIMS, true);
  const otherList = await http()
    .get(`${base(other)}/entitlements`)
    .set(auth(admin));
  assert.ok(otherList.body.data.capabilities.every((c: { enabled: boolean }) => c.enabled));
  const audit = await db.auditLog.findFirstOrThrow({
    where: { action: 'shop.entitlement_changed', entity_id: shop },
  });
  assert.equal(audit.merchant_id, null);
  assert.equal(audit.reason, 'PLATFORM_REVIEW');
  assert.equal((audit.new_value as Record<string, unknown>).note, 'Kiểm tra danh mục');
  await assert.rejects(db.auditLog.update({ where: { id: audit.id }, data: { reason: 'edited' } }));
  // The override lapses: move its expiry into the past, the default applies again.
  await db.shopEntitlement.update({
    where: { merchant_id_capability_id: { merchant_id: shop, capability_id: 'DATA_EXPORT' } },
    data: { effective_until: new Date(Date.now() - 1000) },
  });
  const lapsed = await http().get(`${base()}/entitlements`).set(auth(admin));
  const exp = lapsed.body.data.capabilities.find(
    (c: { capability_id: string }) => c.capability_id === 'DATA_EXPORT'
  );
  assert.deepEqual(
    [exp.enabled, exp.source, exp.version, exp.override.lapsed],
    [true, 'default', 1, true]
  );
  assert.equal(
    (await http().get('/api/v1/me').set(auth(owner))).body.data.capabilities.DATA_EXPORT,
    true
  );
});

test('FEAT-ADM-04 alias shares the catalog row and keeps its original shape', async () => {
  const set = await http()
    .put(`${base()}/entitlements/CARRIER_PERFORMANCE_READ`)
    .set(auth(admin))
    .send(change());
  assert.equal(set.status, 200, set.text);
  const alias = await http().get(`${base()}/entitlements/carrier-performance`).set(auth(admin));
  assert.equal(alias.status, 200, alias.text);
  assert.deepEqual(alias.body.data, {
    merchant_id: shop,
    shop_name: 'Catalog shop',
    capability_id: 'CARRIER_PERFORMANCE_READ',
    enabled: false,
    source: 'explicit',
    version: 1,
  });
  const restore = await http()
    .put(`${base()}/entitlements/carrier-performance`)
    .set(auth(admin))
    .send({ enabled: true, expected_version: 1, reason: 'SHOP_REQUEST' });
  assert.equal(restore.status, 200, restore.text);
  assert.equal(restore.body.data.version, 2);
});

test('D5 limits read with usage, save with version and audit, and may go below usage', async () => {
  await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${shop.slice(0, 8)}`,
      name: 'Kho A',
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  const read = await http().get(`${base()}/limits`).set(auth(admin));
  assert.equal(read.status, 200, read.text);
  assert.equal(read.body.data.version, 0);
  assert.deepEqual(read.body.data.limits, {
    max_active_users: null,
    max_warehouses: null,
    max_branches: null,
    max_carrier_accounts: null,
  });
  // The owner is the one active user; the warehouse is the one active warehouse.
  assert.equal(read.body.data.usage.max_active_users, 1);
  assert.equal(read.body.data.usage.max_warehouses, 1);
  const save = await http()
    .put(`${base()}/limits`)
    .set(auth(admin))
    .send(limitsBody(0, { max_warehouses: 0, max_active_users: 5 }));
  assert.equal(save.status, 200, save.text);
  assert.equal(save.body.data.version, 1);
  assert.equal(save.body.data.limits.max_warehouses, 0);
  assert.equal(save.body.data.usage.max_warehouses, 1);
  assert.equal(await db.warehouse.count({ where: { merchant_id: shop } }), 1);
  const stale = await http()
    .put(`${base()}/limits`)
    .set(auth(admin))
    .send(limitsBody(0, { max_warehouses: 3 }));
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'VERSION_CONFLICT']);
  const bad = await http()
    .put(`${base()}/limits`)
    .set(auth(admin))
    .send({ ...limitsBody(1, {}), limits: { max_warehouses: -1 } });
  assert.equal(bad.status, 400);
  const me = await http().get('/api/v1/me').set(auth(owner));
  assert.deepEqual(me.body.data.shop_limits, {
    max_active_users: { limit: 5, used: 1, reached: false },
    max_warehouses: { limit: 0, used: 1, reached: true },
  });
  const audit = await db.auditLog.findFirstOrThrow({
    where: { action: 'shop.limits_changed', entity_id: shop },
  });
  assert.equal(audit.reason, 'SHOP_REQUEST');
  await assert.rejects(db.auditLog.delete({ where: { id: audit.id } }));
});
