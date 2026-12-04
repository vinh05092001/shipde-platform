import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let warehouseUser: string;
let otherOwner: string;

const query = {
  carrier_code: 'GHN',
  claim_category: 'LOST',
  trigger_event: 'DELIVERED',
  trigger_occurred_at: '2026-12-01T10:00:00Z',
};

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Claim deadline fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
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
  return { token, sid, userId: user.id };
}

/** Built only when awaited, so each request carries its own correlation id. */
const read = (token: string | null, q: Record<string, string> = query) => {
  const req = request(app.getHttpServer())
    .get('/api/v1/claims/deadline')
    .query(q)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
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
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Claim deadline Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Claim deadline shop' })),
  });
  const first = await session(shop, 'OWNER');
  owner = first.token;
  // WAREHOUSE does not hold claim:verify_submit.
  warehouseUser = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  // A DRAFT covering the trigger day, counted from the same event: it must never be used.
  await db.claimPolicyVersion.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      claim_category: 'LOST',
      version: 1,
      status: 'DRAFT',
      trigger_event: 'DELIVERED',
      deadline_days: 30,
      evidence_requirements: ['PACKING_PHOTO'],
      source_reference: 'Fixture contract clause',
      effective_from: new Date('2026-01-01T00:00:00Z'),
      created_by: first.userId,
    },
  });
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

test('AC-CLM-01-02 a draft policy never gives a deadline, in its own shop or another', async () => {
  const res = await read(owner);
  denied(res, 422, 'RULE_NOT_APPROVED');
  assert.equal(res.body.error.retryable, false);
  denied(await read(otherOwner), 422, 'RULE_NOT_APPROVED');
  denied(await read(owner, { ...query, carrier_code: 'VTP' }), 422, 'RULE_NOT_APPROVED');
});

test('AC-CLM-01-04 unknown keys, bad values, future triggers and bodies are 400', async () => {
  const unknown = await read(owner, { ...query, merchant_id: other });
  denied(unknown, 400, 'VALIDATION_ERROR');
  assert.equal(unknown.body.error.fields[0].field, 'merchant_id');
  assert.doesNotMatch(unknown.text, new RegExp(other));
  const impossible = await read(owner, { ...query, trigger_occurred_at: '2026-02-30T10:00:00Z' });
  denied(impossible, 400, 'VALIDATION_ERROR');
  assert.equal(impossible.body.error.fields[0].field, 'trigger_occurred_at');
  const future = new Date(Date.now() + 3600 * 1000).toISOString();
  const ahead = await read(owner, { ...query, trigger_occurred_at: future });
  assert.equal(ahead.body.error.fields[0].code, 'IN_FUTURE');
  const withBody = await read(owner).set('Content-Type', 'application/json').send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
});

test('AC-CLM-01-05 no session, no grant or a revoked session are refused', async () => {
  denied(await read(null), 401, 'UNAUTHENTICATED');
  denied(await read(warehouseUser), 403, 'FORBIDDEN');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
