import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RecommendationWeightsResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const PATH = '/api/v1/shipping-options/recommendation-weights';
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let ops: string;
let warehouse: string;
let otherOwner: string;

const weights = { cost_weight: 60, speed_weight: 25, reliability_weight: 15 };

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Recommendation weights fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
  return { token, sid };
}

const server = () => app.getHttpServer();
const post = (token: string, payload: object) =>
  request(server()).post(PATH).set('Authorization', `Bearer ${token}`).send(payload);
const get = (token: string | null) => {
  const req = request(server()).get(PATH).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const count = (merchant_id: string) =>
  db.recommendationWeightVersion.count({ where: { merchant_id } });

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
    !/^postgres(ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error(
      '[FAIL_CLOSED] Recommendation weight Supertests require a PostgreSQL DATABASE_URL.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Recommendation weights shop' })),
  });
  owner = (await session(shop, 'OWNER')).token;
  // OPS_CSKH quotes carriers (view) but holds no iam:shop_config (edit).
  ops = (await session(shop, 'OPS_CSKH')).token;
  warehouse = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-SEL-02-01 a shop starts on the default profile and saves consecutive versions', async () => {
  const initial = await get(owner);
  assert.equal(initial.status, 200);
  assert.equal(initial.headers['cache-control'], 'private, no-store');
  assert.equal(initial.headers.etag, undefined);
  const start = (initial.body as RecommendationWeightsResponse).data;
  assert.deepEqual(
    { ...start },
    {
      id: null,
      version: 0,
      source: 'DEFAULT',
      cost_weight: 50,
      speed_weight: 30,
      reliability_weight: 20,
      created_by: null,
      created_at: null,
    }
  );
  const first = await post(owner, { expected_version: 0, ...weights });
  assert.equal(first.status, 201);
  assert.equal(first.body.data.version, 1);
  assert.equal(first.body.data.source, 'SHOP');
  const second = await post(owner, {
    expected_version: 1,
    cost_weight: 20,
    speed_weight: 50,
    reliability_weight: 30,
  });
  assert.equal(second.status, 201);
  assert.equal(second.body.data.version, 2);
  const now = (await get(owner)).body as RecommendationWeightsResponse;
  assert.equal(now.data.version, 2);
  assert.equal(now.data.speed_weight, 50);

  const audit = await db.auditLog.findFirstOrThrow({
    where: {
      merchant_id: shop,
      entity_type: 'recommendation_weights',
      entity_id: first.body.data.id,
    },
  });
  assert.equal(audit.action, 'recommendation_weights.version_saved');
  assert.equal(audit.reason, `correlation_id:${first.body.meta.correlation_id}`);
  assert.deepEqual((audit.new_value as Record<string, unknown>).previous_version, 0);
});

test('AC-SEL-02-02 an invalid or malformed body is rejected and writes nothing', async () => {
  const before = await count(shop);
  const foreign = await post(owner, { expected_version: 2, ...weights, merchant_id: other });
  denied(foreign, 400, 'VALIDATION_ERROR');
  assert.equal(foreign.body.error.fields[0].field, 'merchant_id');
  denied(
    await post(owner, { expected_version: 2, ...weights, reliability_weight: 16 }),
    400,
    'VALIDATION_ERROR'
  );
  const malformed = await request(server())
    .post(PATH)
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send('{"cost_weight": 6');
  denied(malformed, 400, 'VALIDATION_ERROR');
  const oversized = await post(owner, { expected_version: 2, ...weights, pad: 'x'.repeat(5000) });
  denied(oversized, 413, 'PAYLOAD_TOO_LARGE');
  const readBody = await get(owner).set('Content-Type', 'application/json').send('{"x":1}');
  denied(readBody, 400, 'VALIDATION_ERROR');
  assert.equal(await count(shop), before);
  assert.equal(await count(other), 0);
});

test('AC-SEL-02-03 a save against a stale version is refused and changes nothing', async () => {
  const before = await count(shop);
  denied(await post(owner, { expected_version: 1, ...weights }), 409, 'CONFLICT');
  denied(await post(owner, { expected_version: 0, ...weights }), 409, 'CONFLICT');
  assert.equal(await count(shop), before);
  assert.equal(((await get(owner)).body as RecommendationWeightsResponse).data.version, 2);
});

test('AC-SEL-02-04 sessions and grants are enforced on both routes', async () => {
  denied(await get(null), 401, 'UNAUTHENTICATED');
  denied(
    await request(server())
      .post(PATH)
      .send({ expected_version: 2, ...weights }),
    401,
    'UNAUTHENTICATED'
  );
  denied(await post(ops, { expected_version: 2, ...weights }), 403, 'FORBIDDEN');
  denied(await get(warehouse), 403, 'FORBIDDEN');
  assert.equal((await get(ops)).status, 200);

  const revoked = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: revoked.sid },
    data: { status: 'REVOKED', is_revoked: true, revoked_at: new Date() },
  });
  const lapsed = await get(revoked.token);
  denied(lapsed, 401, 'SESSION_INVALID');
  assert.equal(lapsed.body.error.next_action, 'LOGIN');
  denied(await post(revoked.token, { expected_version: 2, ...weights }), 401, 'SESSION_INVALID');
  assert.equal(await count(shop), 2);
});

test('AC-SEL-02-05 another shop neither sees nor changes this shop profile', async () => {
  const theirs = (await get(otherOwner)).body as RecommendationWeightsResponse;
  assert.equal(theirs.data.version, 0);
  assert.equal(theirs.data.source, 'DEFAULT');
  // Their first save is version 1 of their own profile, whatever this shop's version is.
  denied(await post(otherOwner, { expected_version: 2, ...weights }), 409, 'CONFLICT');
  const own = await post(otherOwner, {
    expected_version: 0,
    cost_weight: 100,
    speed_weight: 0,
    reliability_weight: 0,
  });
  assert.equal(own.status, 201);
  assert.equal(own.body.data.version, 1);
  const mine = ((await get(owner)).body as RecommendationWeightsResponse).data;
  assert.equal(mine.version, 2);
  assert.equal(mine.cost_weight, 20);
  assert.equal(await count(other), 1);
});
