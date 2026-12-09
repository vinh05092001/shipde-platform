import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { applyBodyParsers } from '../body-parsers';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { AdminAuthGuard } from './admin-auth.guard';
import { AdminOverviewService } from './admin-overview';
import { AdminOverviewController } from './admin-overview.controller';
import { resolveAccessTokenSecret, signAccessToken } from './token.util';

let app: NestExpressApplication;
let db: PrismaService;
const shopIds: string[] = [];
const userIds: string[] = [];
const path = '/api/v1/admin/overview';
const window = { from: '2099-01-31', to: '2099-02-03', group: 'day' };

async function account(role: RoleEnum, merchant_id: string | null) {
  const { id } = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Fixture',
      password_hash: 'unused',
    },
  });
  userIds.push(id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: id, sid, ...(merchant_id && { mid: merchant_id }), role, st: 'active' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      // Admin routes require an MFA-level session (security review 09/12 P1-1).
      auth_assurance: 'MFA',
      mfa_verified_at: new Date(),
      id: sid,
      user_id: id,
      merchant_id,
      device_id: sid,
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
    },
  });
  return token;
}

before(async () => {
  process.env.DATABASE_URL ||=
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : '';
  assert.ok(process.env.DATABASE_URL, 'Supply a test database');
  const fixture = await Test.createTestingModule({
    controllers: [AdminOverviewController],
    providers: [PrismaService, AdminAuthGuard, AdminOverviewService],
  }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
});
after(async () => {
  try {
    if (db) {
      await db.deviceSession.deleteMany({ where: { user_id: { in: userIds } } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
      await db.merchant.deleteMany({ where: { id: { in: shopIds } } });
    }
  } finally {
    await app?.close();
  }
});

test('platform counts, Vietnam boundaries, tenant denial and date validation', async () => {
  const admin = await account('PLATFORM_ADMIN', null);
  const read = (token: string, params = window) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + token)
      .query(params);
  await request(app.getHttpServer()).get(path).expect(401);
  await read(admin).set('Content-Type', 'application/json').send('{').expect(400);
  const baseline = (await read(admin).expect(200)).body.data;
  const status = randomUUID().slice(0, 24);
  for (const instant of [
    '2099-01-30T16:59:59Z',
    '2099-01-30T17:00:00Z',
    '2099-01-31T17:00:00Z',
    '2099-02-03T17:00:00Z',
  ]) {
    const id = randomUUID();
    await db.merchant.create({
      data: { id, code: id, name: 'Fixture', status, created_at: new Date(instant) },
    });
    shopIds.push(id);
  }
  const otherShops = Array.from({ length: 8 }, () => randomUUID());
  await db.merchant.createMany({
    data: otherShops.map((id) => ({ id, code: id, name: 'Fixture' })),
  });
  shopIds.push(...otherShops);
  const owner = await account('OWNER', shopIds[0]);
  const scoped = await account('PLATFORM_ADMIN', shopIds[0]);
  await read(owner, { ...window, group: 'invalid' }).expect(403);
  await read(scoped).expect(403);
  for (const bad of [
    { from: '2099-02-30' },
    { to: '2098-01-01' },
    { to: '2100-01-01' },
    { group: 'year' },
  ])
    await read(admin, { ...window, ...bad }).expect(400);
  const res = await read(admin).expect(200);
  assert.match(res.headers['cache-control'], /no-store/);
  const data = res.body.data;
  assert.equal(data.shops_by_status[status], 4);
  assert.equal(data.users_by_role.OWNER, (baseline.users_by_role.OWNER ?? 0) + 1);
  assert.equal(data.users_by_role.PLATFORM_ADMIN, baseline.users_by_role.PLATFORM_ADMIN + 1);
  assert.deepEqual(
    data.registrations.map((r: { count: number }) => r.count),
    [1, 1, 0, 0]
  );
  for (const [group, starts] of [
    ['week', ['2099-01-26', '2099-02-02']],
    ['month', ['2099-01-01', '2099-02-01']],
  ] as const) {
    const result = (await read(admin, { ...window, group }).expect(200)).body.data.registrations;
    assert.deepEqual(
      result.map((r: { start: string }) => r.start),
      starts
    );
    assert.deepEqual(
      result.map((r: { count: number }) => r.count),
      group === 'week' ? [2, 0] : [1, 1]
    );
  }
  assert.ok(data.next_after);
  await read(admin).query({ after: 'invalid' }).expect(400);
  let page = data;
  const seen = new Map();
  for (;;) {
    assert.ok(page.shops.length <= 10);
    for (const shop of page.shops) {
      assert.ok(!seen.has(shop.id));
      assert.deepEqual(Object.keys(shop).sort(), ['id', 'name', 'users_by_role']);
      seen.set(shop.id, shop.users_by_role);
    }
    if (!page.next_after) break;
    page = (await read(admin).query({ after: page.next_after }).expect(200)).body.data;
  }
  assert.deepEqual(seen.get(shopIds[0]), { OWNER: 1, PLATFORM_ADMIN: 1 });
  assert.deepEqual(seen.get(shopIds[1]), {});
});
