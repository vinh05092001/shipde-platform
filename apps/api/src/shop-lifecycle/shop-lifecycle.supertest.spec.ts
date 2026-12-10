import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { hashPassword } from '../auth/password.util';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const shops = [randomUUID(), randomUUID(), randomUUID()];
const users: string[] = [];
let app: NestExpressApplication;
let db: PrismaService;
let admin: string;
const path = (shop: string) => `/api/v1/admin/shops/${shop}/lifecycle`;
const http = () => request(app.getHttpServer());
const get = (shop: string, token = admin) =>
  http()
    .get(path(shop))
    .set('Authorization', 'Bearer ' + token);
const put = (shop: string, body: unknown, token = admin) =>
  http()
    .put(path(shop))
    .set('Authorization', 'Bearer ' + token)
    .send(body as object);

async function login(
  role: RoleEnum,
  merchant_id: string | null,
  mfa = false,
  verifiedAt = new Date()
) {
  const user = await db.user.create({
    data: { merchant_id, role, status: 'active', full_name: 'Fixture', password_hash: 'unused' },
  });
  users.push(user.id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    {
      sub: user.id,
      sid,
      mid: merchant_id,
      role,
      st: 'ACTIVE',
      ...(mfa && { auth_assurance: 'MFA', mfa_verified_at: verifiedAt.toISOString() }),
    },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: user.id,
      merchant_id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      ...(mfa && { auth_assurance: 'MFA', mfa_verified_at: verifiedAt }),
    },
  });
  return token;
}

before(async () => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url) throw new Error('Disposable PostgreSQL DATABASE_URL required');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Keep the synthetic login client out of the shared loopback quota in CI.
  app.set('trust proxy', 1);
  await app.init();
  db = app.get(PrismaService);
  const { RbacService } = await import('../rbac/rbac.service.js');
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: shops.map((id) => ({ id, code: id, name: 'Lifecycle fixture' })),
  });
  admin = await login('PLATFORM_ADMIN', null, true);
});

after(async () => {
  try {
    if (db) {
      // Lifecycle history is immutable and kept (merchant_id is null, so no cascade touches it).
      await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
      await db.auditLog.deleteMany({
        where: { user_id: { in: users }, NOT: { action: 'shop.lifecycle_changed' } },
      });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.merchant.deleteMany({ where: { id: { in: shops } } });
    }
  } finally {
    await app?.close();
  }
});

const change = (state: string, expected_version: number, reason = 'NON_PAYMENT') => ({
  state,
  expected_version,
  reason,
  note: 'Quá hạn thanh toán tháng 11',
});

test('AC-ADM-05-01 only an active shopless PLATFORM_ADMIN with MFA can read or change lifecycle', async () => {
  await http().get(path(shops[0])).expect(401);
  await get(shops[0], 'v1.invalid').expect(401);
  for (const [role, shop] of [
    ['OWNER', shops[0]],
    ['ACCOUNTANT', shops[0]],
    ['PLATFORM_ADMIN', shops[0]],
  ] as const) {
    const token = await login(role, shop, true);
    await get(shops[0], token).expect(403);
    await put(shops[0], change('SUSPENDED', 0), token).expect(403);
  }
  const suspended = await login('PLATFORM_ADMIN', null, true);
  await db.user.update({ where: { id: users.at(-1)! }, data: { status: 'suspended' } });
  await get(shops[0], suspended).expect(403);

  const noMfa = await login('PLATFORM_ADMIN', null);
  const refusedRead = await get(shops[0], noMfa).expect(403);
  assert.equal(refusedRead.body.error.code, 'MFA_REQUIRED');
  const refusedChange = await put(shops[0], change('SUSPENDED', 0), noMfa).expect(403);
  assert.equal(refusedChange.body.error.code, 'MFA_REQUIRED');

  const withMfa = await login('PLATFORM_ADMIN', null, true);
  const read = await get(shops[0], withMfa).expect(200);
  assert.equal(read.body.data.state, 'ACTIVE');
  assert.equal(read.body.data.version, 0);
  assert.equal(read.headers['cache-control'], 'private, no-store');
  await get(randomUUID()).expect(404);
  await get('not-a-uuid').expect(404);
});

test('AC-ADM-05-11 a change needs MFA verified in the last 30 minutes; nothing is written otherwise', async () => {
  const shop = shops[2];
  const history = () =>
    db.auditLog.count({ where: { action: 'shop.lifecycle_changed', entity_id: shop } });
  const stale = await login('PLATFORM_ADMIN', null, true, new Date(Date.now() - 31 * 60 * 1000));
  // A read keeps the MFA-session rule only.
  assert.equal((await get(shop, stale).expect(200)).body.data.state, 'ACTIVE');
  for (const body of [change('SUSPENDED', 0), change('CLOSED', 0, 'OTHER')]) {
    const refused = await put(shop, body, stale).expect(403);
    assert.equal(refused.body.error.code, 'MFA_FRESH_AUTH_REQUIRED');
  }
  const unchanged = await db.merchant.findUniqueOrThrow({ where: { id: shop } });
  assert.equal(unchanged.lifecycle_state, 'ACTIVE');
  assert.equal(unchanged.lifecycle_version, 0);
  assert.equal(unchanged.status.toLowerCase(), 'active');
  assert.equal(await history(), 0);

  // No MFA at all keeps the existing MFA_REQUIRED answer.
  const noMfa = await login('PLATFORM_ADMIN', null);
  const refused = await put(shop, change('SUSPENDED', 0), noMfa).expect(403);
  assert.equal(refused.body.error.code, 'MFA_REQUIRED');

  const fresh = await login('PLATFORM_ADMIN', null, true, new Date(Date.now() - 29 * 60 * 1000));
  const changed = await put(shop, change('RESTRICTED', 0), fresh).expect(200);
  assert.equal(changed.body.data.state, 'RESTRICTED');
  assert.equal(changed.body.data.version, 1);
  assert.equal(await history(), 1);
  const reopened = await put(
    shop,
    { state: 'ACTIVE', expected_version: 1, reason: 'REOPEN', note: 'Đã rà soát xong' },
    fresh
  ).expect(200);
  assert.equal(reopened.body.data.state, 'ACTIVE');
});

test('AC-ADM-05-02 a change is versioned, audited in the same transaction and immutable', async () => {
  const shop = shops[0];
  for (const bad of [
    {},
    { ...change('SUSPENDED', 0), extra: true },
    { ...change('SUSPENDED', 0), note: '' },
    { ...change('SUSPENDED', 0), note: 'x'.repeat(501) },
    change('SUSPENDED', 0, 'OTHER'),
    change('PAUSED', 0),
    change('SUSPENDED', 0, 'REOPEN'),
  ]) {
    const res = await put(shop, bad).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
  await put(randomUUID(), change('SUSPENDED', 0)).expect(404);

  const res = await put(shop.toUpperCase(), change('SUSPENDED', 0)).expect(200);
  assert.equal(res.body.data.state, 'SUSPENDED');
  assert.equal(res.body.data.version, 1);
  assert.equal(res.body.data.history[0].note, 'Quá hạn thanh toán tháng 11');
  assert.equal(res.body.data.history[0].previous_state, 'ACTIVE');
  for (const id of [shop, shop.toUpperCase()]) {
    assert.deepEqual((await get(id).expect(200)).body.data.history, res.body.data.history);
  }
  const row = await db.merchant.findUniqueOrThrow({ where: { id: shop } });
  assert.equal(row.lifecycle_state, 'SUSPENDED');
  assert.equal(row.status, 'suspended');
  const audits = await db.auditLog.findMany({
    where: { action: 'shop.lifecycle_changed', entity_id: shop },
  });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].merchant_id, null);
  assert.equal(audits[0].reason, 'NON_PAYMENT');

  // Stale version.
  const stale = await put(shop, change('CLOSED', 0)).expect(409);
  assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
  // Same state at the current version: nothing new is written.
  await put(shop, change('SUSPENDED', 1)).expect(200);
  assert.equal(
    await db.auditLog.count({ where: { action: 'shop.lifecycle_changed', entity_id: shop } }),
    1
  );
  // History rows cannot be edited or removed.
  await assert.rejects(
    db.auditLog.update({ where: { id: audits[0].id }, data: { reason: 'ABUSE' } })
  );
  await assert.rejects(db.auditLog.delete({ where: { id: audits[0].id } }));

  // Two racing writers on one version: exactly one wins.
  const racers = await Promise.all([
    put(shop, change('RESTRICTED', 1, 'PLATFORM_REVIEW')),
    put(shop, change('CLOSED', 1, 'ABUSE')),
  ]);
  assert.deepEqual(racers.map((r) => r.status).sort(), [200, 409]);
  const after = await get(shop).expect(200);
  assert.equal(after.body.data.version, 2);
  assert.equal(after.body.data.history.length, 2);

  const reopened = await put(shop, {
    state: 'ACTIVE',
    expected_version: 2,
    reason: 'REOPEN',
    note: 'Đã thanh toán',
  }).expect(200);
  assert.equal(reopened.body.data.state, 'ACTIVE');
  assert.equal((await db.merchant.findUniqueOrThrow({ where: { id: shop } })).status, 'active');
  // Previously written mixed-case keys are immutable. They remain visible alongside new rows.
  await db.auditLog.create({
    data: {
      action: 'shop.lifecycle_changed',
      entity_type: 'shop_lifecycle',
      entity_id: shop.toUpperCase(),
      new_value: { state: 'ACTIVE', version: 0 },
      created_at: new Date(0),
    },
  });
  const history = (await get(shop).expect(200)).body.data.history;
  assert.deepEqual(
    history.map((row: { version: number }) => row.version),
    [3, 2, 1, 0]
  );
  assert.equal(history[3].previous_state, null);
  assert.equal(history[3].actor_id, null);
});

test('AC-ADM-05-03/04 restricted shops keep reads but not new work; closed shops keep the owner', async () => {
  const shop = shops[1];
  const owner = await login('OWNER', shop);
  const staff = await login('OPS_CSKH', shop);
  const staffId = users.at(-1)!;
  const otherSession = await db.deviceSession.create({
    data: {
      user_id: staffId,
      merchant_id: shop,
      device_id: randomUUID(),
      session_token_hash: randomUUID(),
      expires_at: new Date(Date.now() + 3600000),
    },
  });
  const newWork = (token: string) =>
    http()
      .post('/api/v1/pickup-requests')
      .set('Authorization', 'Bearer ' + token)
      .set('Idempotency-Key', randomUUID())
      .send({});

  // ACTIVE: the guard lets the request reach the route's own validation.
  const active = await newWork(owner);
  assert.notEqual(active.body?.error?.code, 'SHOP_RESTRICTED');

  let version = 0;
  for (const state of ['RESTRICTED', 'SUSPENDED']) {
    await put(shop, change(state, version, 'PLATFORM_REVIEW')).expect(200);
    version += 1;
    const refused = await newWork(owner).expect(403);
    assert.equal(refused.body.error.code, 'SHOP_RESTRICTED');
    assert.match(refused.body.error.message, /Cửa hàng/);
    const me = await http()
      .get('/api/v1/me')
      .set('Authorization', 'Bearer ' + staff)
      .expect(200);
    assert.equal(me.body.data.merchant.lifecycle_state, state);
  }

  await put(shop, change('CLOSED', version, 'SHOP_REQUEST')).expect(200);
  const staffRefused = await http()
    .get('/api/v1/me')
    .set('Authorization', 'Bearer ' + staff)
    .expect(403);
  assert.equal(staffRefused.body.error.code, 'SHOP_CLOSED');
  const sessions = '/api/v1/sessions';
  const auth = 'Bearer ' + staff;
  const list = await http().get(sessions).set('Authorization', auth).expect(200);
  assert.equal(list.body.data.length, 1);
  const [current] = list.body.data;
  assert.equal(current.is_current, true);
  const other = await http()
    .delete(`${sessions}/${otherSession.id}`)
    .set('Authorization', auth)
    .expect(403);
  assert.equal(other.body.error.code, 'SHOP_CLOSED');
  const revoked = await http()
    .delete(`${sessions}/${current.session_id}`)
    .set('Authorization', auth)
    .expect(200);
  assert.equal(revoked.body.status, 'REVOKED');
  await http().get(sessions).set('Authorization', auth).expect(401);
  assert.equal(
    (await db.deviceSession.findUniqueOrThrow({ where: { id: otherSession.id } })).status,
    'ACTIVE'
  );
  const ownerMe = await http()
    .get('/api/v1/me')
    .set('Authorization', 'Bearer ' + owner)
    .expect(200);
  assert.equal(ownerMe.body.data.merchant.lifecycle_state, 'CLOSED');
  const ownerWrite = await newWork(owner).expect(403);
  assert.equal(ownerWrite.body.error.code, 'SHOP_CLOSED');

  // A non-owner cannot start a new session in a CLOSED shop.
  const email = `closed-${randomUUID().slice(0, 8)}@shipde.test`;
  const password = 'Lifecycle#2026';
  const member = await db.user.create({
    data: {
      merchant_id: shop,
      email,
      full_name: 'Closed shop staff',
      password_hash: await hashPassword(password),
      role: 'OPS_CSKH',
      status: 'active',
      email_verified_at: new Date(),
      terms_accepted_at: new Date(),
      terms_version: '2026.1',
    },
  });
  users.push(member.id);
  const signIn = await http()
    .post('/auth/login')
    .set('x-forwarded-for', '203.0.113.205')
    .send({ identifier: email, password })
    .expect(403);
  assert.equal(signIn.body.error.code, 'SHOP_CLOSED');
  assert.equal(await db.deviceSession.count({ where: { user_id: member.id } }), 0);
});
