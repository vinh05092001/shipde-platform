import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RetentionPolicyListResponse, RetentionPolicyResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const PATH = '/api/v1/privacy/retention-policies';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let ops: string;
let warehouse: string;
let otherOwner: string;

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Retention fixture',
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
  return token;
}

const server = () => app.getHttpServer();
const put = (token: string | null, payload: string) => {
  const req = request(server())
    .put(PATH)
    .set('x-correlation-id', randomUUID())
    .set('Content-Type', 'application/json');
  return (token === null ? req : req.set('Authorization', `Bearer ${token}`)).send(payload);
};
const get = (token: string | null) => {
  const req = request(server()).get(PATH).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const audits = (merchant: string) =>
  db.auditLog.findMany({
    where: { merchant_id: merchant, entity_type: 'retention_policy' },
    orderBy: { created_at: 'asc' },
  });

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
  if (!parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || !parsed.hostname)
    throw new Error('[FAIL_CLOSED] Retention Supertests require a PostgreSQL DATABASE_URL.');
  if (parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Retention Supertests require a database name.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Retention shop' })),
  });
  owner = await session(shop, 'OWNER');
  // OPS_CSKH holds iam:shop_view but not iam:shop_config; WAREHOUSE holds neither.
  ops = await session(shop, 'OPS_CSKH');
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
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

test('AC-SEC-01-01 an owner sets a period once per change and readers see every class', async () => {
  const empty = (await get(owner).expect(200)).body as RetentionPolicyListResponse;
  assert.deepEqual(
    empty.data.map((p) => [p.data_class, p.retention_days, p.updated_by]),
    [
      ['SOURCE_ORDER_PII', null, null],
      ['IMPORT_RAW_FILES', null, null],
      ['EXPORT_FILES', null, null],
      ['EVIDENCE_MEDIA', null, null],
    ]
  );
  const body = '{"data_class":"SOURCE_ORDER_PII","retention_days":730}';
  const set = await put(owner, body).expect(200);
  assert.equal(set.headers['cache-control'], 'private, no-store');
  assert.equal(set.headers.etag, undefined);
  const stored = (set.body as RetentionPolicyResponse).data;
  assert.equal(stored.retention_days, 730);
  await put(owner, body).expect(200);
  await put(owner, '{"data_class":"SOURCE_ORDER_PII","retention_days":null}').expect(200);
  // An unset class is already null: setting it to null writes no row and no audit.
  await put(owner, '{"data_class":"IMPORT_RAW_FILES","retention_days":null}').expect(200);
  const rows = await audits(shop);
  assert.equal(rows.length, 2, 'an unchanged value writes no audit row');
  assert.equal(rows[0].action, 'privacy.retention_policy_set');
  assert.deepEqual(rows[0].old_value, { data_class: 'SOURCE_ORDER_PII', retention_days: null });
  assert.equal((rows[0].new_value as { retention_days: number }).retention_days, 730);
  assert.deepEqual(rows[1].old_value, { data_class: 'SOURCE_ORDER_PII', retention_days: 730 });
  await put(owner, '{"data_class":"EVIDENCE_MEDIA","retention_days":1825}').expect(200);
  const list = (await get(ops).expect(200)).body as RetentionPolicyListResponse;
  assert.equal(list.data[0].retention_days, null);
  assert.equal(list.data[3].retention_days, 1825);
  assert.equal(typeof list.meta.correlation_id, 'string');
});

test('AC-SEC-01-02 invalid bodies give 400 by field and write nothing', async () => {
  const before = (await audits(shop)).length;
  for (const [payload, field] of [
    ['{"data_class":"EXPORT_FILES","retention_days":90,"merchant_id":"x"}', 'merchant_id'],
    ['{"data_class":"EXPORT_FILES","retention_days":90.0}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":30,"retention_days":90}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":10}', 'retention_days'],
    ['{"data_class":"OTHER","retention_days":90}', 'data_class'],
    ['{"data_class":', 'body'],
  ]) {
    const res = await put(owner, payload);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, field, payload);
  }
  denied(await put(owner, `{"data_class":"${'x'.repeat(2000)}"}`), 413, 'PAYLOAD_TOO_LARGE');
  assert.equal((await audits(shop)).length, before);
  const list = (await get(owner).expect(200)).body as RetentionPolicyListResponse;
  assert.equal(list.data[2].retention_days, null);
});

test('AC-SEC-01-03 no session is 401; missing grants are 403 with no data', async () => {
  denied(await get(null), 401, 'UNAUTHENTICATED');
  denied(
    await put(null, '{"data_class":"EXPORT_FILES","retention_days":90}'),
    401,
    'UNAUTHENTICATED'
  );
  // Body problems are reported only after the session checks.
  denied(await put(null, '{"data_class":'), 401, 'UNAUTHENTICATED');
  denied(await put(null, 'x'.repeat(2000)), 401, 'UNAUTHENTICATED');
  denied(await get(warehouse), 403, 'FORBIDDEN');
  denied(await put(ops, '{"data_class":"EXPORT_FILES","retention_days":90}'), 403, 'FORBIDDEN');
  denied(
    await put(warehouse, '{"data_class":"EXPORT_FILES","retention_days":90}'),
    403,
    'FORBIDDEN'
  );
  const list = (await get(owner).expect(200)).body as RetentionPolicyListResponse;
  assert.equal(list.data[2].retention_days, null);
});

test('AC-SEC-01-04 another shop neither sees nor changes this shop settings', async () => {
  const theirs = (await get(otherOwner).expect(200)).body as RetentionPolicyListResponse;
  assert.ok(theirs.data.every((p) => p.retention_days === null && p.updated_by === null));
  await put(otherOwner, '{"data_class":"EVIDENCE_MEDIA","retention_days":30}').expect(200);
  const ours = (await get(owner).expect(200)).body as RetentionPolicyListResponse;
  assert.equal(ours.data[3].retention_days, 1825);
  assert.equal((await audits(other)).length, 1);
});
