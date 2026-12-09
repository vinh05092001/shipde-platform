import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { AuditLogListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { SUPPORT_READ_ACTION } from './support-audit-log.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const users: string[] = [];
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let operator: string;

/** A live session for a shop user, or for a Ship Dễ operator (no shop) when merchant is null. */
async function session(merchant: string | null, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Support audit fixture',
      email: `${randomUUID()}@example.invalid`,
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
    },
  });
  users.push(user.id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, ...(merchant && { mid: merchant }), role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id: merchant,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      ...(role === 'PLATFORM_ADMIN' && merchant === null
        ? { auth_assurance: 'MFA' as const, mfa_verified_at: new Date() }
        : {}),
      expires_at: new Date(Date.now() + 3600000),
      last_active_at: new Date(),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}

const server = () => app.getHttpServer();
const operatorRead = (merchant: string, token = operator) =>
  request(server())
    .get(`/api/v1/admin/shops/${merchant}/audit-logs`)
    .set('Authorization', `Bearer ${token}`);
const readEvents = (merchant: string) =>
  db.auditLog.findMany({ where: { merchant_id: merchant, action: SUPPORT_READ_ACTION } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error(
      '[FAIL_CLOSED] Support audit log Supertests require a PostgreSQL DATABASE_URL.'
    );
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Support audit shop' })),
  });
  owner = await session(shop, 'OWNER');
  operator = await session(null, 'PLATFORM_ADMIN');
  // One event in each shop, so a read that crossed shops would show the other one.
  await db.auditLog.createMany({
    data: [shop, other].map((merchant_id) => ({
      merchant_id,
      user_id: randomUUID(),
      action: 'BRANCH_DEACTIVATED',
      entity_type: 'branch',
      entity_id: randomUUID(),
    })),
  });
});

after(async () => {
  try {
    if (db) {
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
      await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-ADM-03-19 an operator reads a shop log only inside its consent, and each read is logged', async () => {
  denied(await operatorRead(shop), 403, 'SUPPORT_ACCESS_REQUIRED');
  denied(await operatorRead(shop, owner), 403, 'FORBIDDEN');
  assert.equal((await readEvents(shop)).length, 0, 'a refused read writes nothing');

  const granted = await request(server())
    .post('/api/v1/support/access-grants')
    .set('Authorization', `Bearer ${owner}`)
    .send({ purpose: 'SUPPORT_REQUEST', duration_hours: 2 });
  assert.equal(granted.status, 201);
  const grantId: string = granted.body.data.id;

  const res = await operatorRead(shop)
    .query({ entity_type: 'branch' })
    .set('Content-Type', 'application/json')
    .send('{"merchant_id": broken');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const page = (res.body as AuditLogListResponse).data;
  assert.equal(page.items.length, 1, 'only the granted shop rows');
  assert.equal(page.items[0]?.action, 'BRANCH_DEACTIVATED');

  denied(await operatorRead(other), 403, 'SUPPORT_ACCESS_REQUIRED');
  denied(await operatorRead('not-a-shop'), 403, 'SUPPORT_ACCESS_REQUIRED');
  assert.equal((await readEvents(other)).length, 0);

  const events = await readEvents(shop);
  assert.equal(events.length, 1, 'one row per served page');
  assert.equal(events[0]?.entity_type, 'support_access_grant');
  assert.equal(events[0]?.entity_id, grantId);
  assert.equal((events[0]?.new_value as { purpose: string }).purpose, 'SUPPORT_REQUEST');
  assert.equal((events[0]?.new_value as { items: number }).items, 1);

  // The shop sees the operator's read in its own log.
  const own = await request(server())
    .get('/api/v1/audit-logs')
    .query({ action: SUPPORT_READ_ACTION })
    .set('Authorization', `Bearer ${owner}`);
  assert.equal(own.status, 200);
  assert.equal(own.body.data.items.length, 1);
  assert.equal(own.body.data.items[0].entity_id, grantId);

  const withdrawn = await request(server())
    .post('/api/v1/support/access-grants/revoke-active')
    .set('Authorization', `Bearer ${owner}`);
  assert.equal(withdrawn.status, 200);
  denied(await operatorRead(shop), 403, 'SUPPORT_ACCESS_REQUIRED');

  // A grant whose window has passed allows nothing either.
  const hourAgo = Date.now() - 3600 * 1000;
  await db.supportAccessGrant.create({
    data: {
      merchant_id: shop,
      purpose: 'ONBOARDING',
      granted_by: randomUUID(),
      granted_at: new Date(hourAgo - 3600 * 1000),
      expires_at: new Date(hourAgo),
    },
  });
  denied(await operatorRead(shop), 403, 'SUPPORT_ACCESS_REQUIRED');
  assert.equal((await readEvents(shop)).length, 1);
});
