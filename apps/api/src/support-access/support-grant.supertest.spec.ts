import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Controller, Get, Module, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CARRIER_PROBE, type CarrierProbes } from '../carrier-accounts/carrier-probe';
import { ConnectQueueConsumer } from '../carrier-accounts/connect-consumer';
import { exerciseCarrierGrant } from './carrier-grant-http.fixture';
import { carrierGrantRaces } from './carrier-grant-races.fixture';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SupportAccessRequestResponse } from '@shipde/contracts';
import type { Response } from 'express';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { PrismaModule } from '../prisma/prisma.module';
import type { PrismaService } from '../prisma/prisma.service';
import { SessionGuard } from '../session/session.guard';
import { SessionModule } from '../session/session.module';
import { SupportAccessExceptionFilter } from './support-access.filter';
import { SUPPORT_REQUEST_ACTION, SupportGrantGuard } from './support-grant.guard';

/** A support write route as later slices will declare one: SessionGuard, then SupportGrantGuard. */
@Controller('api/v1/test-support/shops')
@UseGuards(SessionGuard, SupportGrantGuard)
@UseFilters(SupportAccessExceptionFilter)
class ProbeController {
  @Post(':merchantId/notes')
  write(@Req() _req: unknown, @Res() res: Response) {
    res.status(200).json({ ok: true });
  }

  @Get(':merchantId/notes')
  read(@Req() _req: unknown, @Res() res: Response) {
    res.status(200).json({ ok: true });
  }
}

@Module({
  imports: [PrismaModule, SessionModule],
  controllers: [ProbeController],
  providers: [SessionGuard, SupportGrantGuard],
})
class ProbeModule {}

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const users: string[] = [];
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let ownerId: string;
let ops: string;
let otherOwner: string;
let operator: string;
let operatorId: string;
const vault = new CarrierVault(randomBytes(32));
const carrier: CarrierProbes = {
  canProbe: () => true,
  probe: async () => ({ kind: 'ACCOUNT_VERIFIED' }),
};

async function session(merchant: string | null, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Support grant fixture',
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
      expires_at: new Date(Date.now() + 3600000),
      last_active_at: new Date(),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      ...(merchant === null && role === 'PLATFORM_ADMIN'
        ? { auth_assurance: 'MFA', mfa_verified_at: new Date() }
        : {}),
    },
  });
  return { token, id: user.id };
}

const server = () => app.getHttpServer();
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const grant = (scope?: string) =>
  request(server())
    .post('/api/v1/support/access-grants')
    .set(auth(owner))
    .send({ purpose: 'SUPPORT_REQUEST', duration_hours: 2, ...(scope && { scope }) });
const revoke = () =>
  request(server()).post('/api/v1/support/access-grants/revoke-active').set(auth(owner));
const probe = (method: 'get' | 'post', merchant = shop) =>
  request(server())
    [method](`/api/v1/test-support/shops/${merchant}/notes?phone=0909123456`)
    .set(auth(operator))
    .set('Content-Type', 'application/json')
    .send(method === 'post' ? '{"note":"Gọi 0909123456"}' : undefined);
const requestRows = (merchant: string) =>
  db.auditLog.findMany({
    where: { merchant_id: merchant, action: SUPPORT_REQUEST_ACTION },
    orderBy: { created_at: 'asc' },
  });
const ownList = (token = owner, query: Record<string, string> = {}) =>
  request(server()).get('/api/v1/support/access-grants/requests').query(query).set(auth(token));

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'.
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
    throw new Error('[FAIL_CLOSED] Support grant Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule, ProbeModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(CARRIER_PROBE)
    .useValue(carrier)
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Support grant shop' })),
  });
  const shopOwner = await session(shop, 'OWNER');
  owner = shopOwner.token;
  ownerId = shopOwner.id;
  ops = (await session(shop, 'OPS_CSKH')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  const op = await session(null, 'PLATFORM_ADMIN');
  operator = op.token;
  operatorId = op.id;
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

test('AC-SEC-02-09..11 READ_ONLY by default, writes refused and every request audited', async () => {
  const outside = await probe('get');
  assert.equal(outside.status, 403);
  assert.equal(outside.body.error.code, 'SUPPORT_ACCESS_REQUIRED');
  assert.equal((await requestRows(shop)).length, 0, 'no grant, nothing recorded');

  const readOnly = await grant();
  assert.equal(readOnly.status, 201);
  assert.equal(readOnly.body.data.scope, 'READ_ONLY');
  const readOnlyId: string = readOnly.body.data.id;

  assert.equal((await probe('get')).status, 200);
  const refused = await probe('post');
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, 'SUPPORT_READ_ONLY');
  assert.equal(typeof refused.body.meta.correlation_id, 'string');

  // The real support route is under the same guard.
  const audit = await request(server())
    .get(`/api/v1/admin/shops/${shop}/audit-logs`)
    .set(auth(operator));
  assert.equal(audit.status, 200);

  assert.equal((await revoke()).status, 200);
  const readWrite = await grant('READ_WRITE');
  assert.equal(readWrite.status, 201);
  assert.equal(readWrite.body.data.scope, 'READ_WRITE');
  assert.equal((await probe('post')).status, 200);

  const rows = await requestRows(shop);
  assert.deepEqual(
    rows.map((r) => {
      const v = r.new_value as Record<string, unknown>;
      return [v.support_grant_id, v.method, v.route_template, v.outcome, r.actor];
    }),
    [
      [readOnlyId, 'GET', '/api/v1/test-support/shops/:merchantId/notes', 'ADMITTED', operatorId],
      [
        readOnlyId,
        'POST',
        '/api/v1/test-support/shops/:merchantId/notes',
        'DENIED_READ_ONLY',
        operatorId,
      ],
      [readOnlyId, 'GET', '/api/v1/admin/shops/:merchantId/audit-logs', 'ADMITTED', operatorId],
      [
        readWrite.body.data.id,
        'POST',
        '/api/v1/test-support/shops/:merchantId/notes',
        'ADMITTED',
        operatorId,
      ],
    ]
  );
  // No body, query string or parameter value reaches the shop's log.
  assert.ok(!JSON.stringify(rows).includes('0909123456'));
  assert.ok(!JSON.stringify(rows).includes('Gọi'));
  assert.equal((await requestRows(other)).length, 0);
  assert.equal((await probe('get', other)).status, 403);
});

test('AC-SEC-02-13 the owner lists the requests; other roles and shops cannot', async () => {
  const res = await ownList();
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const page = (res.body as SupportAccessRequestResponse).data;
  assert.equal(page.page, 1);
  assert.equal(page.has_more, false);
  assert.equal(page.items.length, 4);
  assert.equal(page.items[0]?.method, 'POST', 'newest first');
  assert.deepEqual(
    page.items.map((i) => i.outcome),
    ['ADMITTED', 'ADMITTED', 'DENIED_READ_ONLY', 'ADMITTED']
  );
  assert.equal(page.items[0]?.actor_id, operatorId);

  const theirs = await ownList(otherOwner);
  assert.equal(theirs.status, 200);
  assert.equal(theirs.body.data.items.length, 0);

  const notOwner = await ownList(ops);
  assert.equal(notOwner.status, 403);
  assert.equal(notOwner.body.error.code, 'FORBIDDEN');

  const platform = await ownList(operator);
  assert.equal(platform.status, 403);

  const hint = await ownList(owner, { merchant_id: other });
  assert.equal(hint.status, 400);
  assert.equal(hint.body.error.code, 'VALIDATION_ERROR');
  assert.equal((await ownList(owner, { page: '0' })).status, 400);
});

test('G2 scope, rotation, replay and owner attribution', async () => {
  await exerciseCarrierGrant(request(server()), db, app.get(ConnectQueueConsumer), {
    shop,
    other,
    owner,
    otherOwner,
    operator,
    operatorId,
  });
});

const races = () =>
  carrierGrantRaces(request(server()), db, vault, carrier, {
    shop,
    owner,
    ownerId,
    operator,
    operatorId,
  });

test('G2 connect rolls back all effects when its grant expires during writes', () =>
  races().connectExpires());
for (const first of ['connect', 'withdrawal'] as const) {
  test(`G2 concurrent connect and owner withdrawal serialize with ${first} first`, () =>
    races().connectAndWithdraw(first));
}
for (const boundary of ['account lock', 'mutation'] as const) {
  for (const authority of ['grant', 'MFA'] as const) {
    test(`G2 rotation rolls back when ${authority} expires during ${boundary}`, (t) =>
      races().rotationExpires(t, authority, boundary));
  }
}
test('G2 diagnostic skips dispatch when consent is withdrawn after decryption', (t) =>
  races().probeWithdrawnBeforeDispatch(t));
test('G2 owner can withdraw consent during a carrier call and its result is suppressed', (t) =>
  races().probeWithdrawnWhileDispatched(t, false));
test('G2 withdrawal during the first GHN page prevents the follow-up request', (t) =>
  races().probeWithdrawnWhileDispatched(t, true));
