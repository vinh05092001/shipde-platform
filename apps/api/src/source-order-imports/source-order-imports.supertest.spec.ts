import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const FILE_LIMIT = 2048;

test('FEAT-IMP-03 source-order profile over HTTP', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  assert.ok(
    parsed &&
      /^postgres(?:ql)?:$/.test(parsed.protocol) &&
      parsed.hostname &&
      parsed.pathname.length > 1,
    '[FAIL_CLOSED] Inject DATABASE_URL for a PostgreSQL test database'
  );
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  t.after(() => {
    for (const [name, value] of [
      ['DATABASE_URL', inherited.url],
      ['AUTH_TOKEN_SECRET', inherited.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { applyBodyParsers } = await import('../body-parsers');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { SourceOrderImportsModule } = await import('./source-order-imports.module');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [SourceOrderImportsModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024, FILE_LIMIT);
  await app.init();
  await app.get(RbacService).seedPromise;
  const merchants: string[] = [];
  const route = '/api/v1/imports/source-orders/profile';
  t.after(async () => {
    try {
      if (merchants.length) {
        const merchant_id = { in: merchants };
        await db.deviceSession.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app.close();
    }
  });

  async function member(role: RoleEnum) {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Profile', code: merchantId } });
    merchants.push(merchantId);
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'Test user',
        password_hash: randomUUID(),
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role, st: 'ACTIVE' },
      signingKey,
      300
    );
    await db.deviceSession.create({
      data: {
        id: sessionId,
        merchant_id: merchantId,
        user_id: userId,
        device_id: randomUUID(),
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    const auth = `Bearer ${token}`;
    // Built only when awaited, one request at a time.
    return {
      merchantId,
      post: (body: string | Buffer, type = 'text/csv; charset=utf-8') =>
        request(app.getHttpServer())
          .post(route)
          .set('Authorization', auth)
          .set('Content-Type', type)
          .send(body),
    };
  }

  const file = 'source_order_id,expected_cod_vnd,fee_payer\nP-1,450000,SHOP\nP-2,1.5,secret-x\n';

  await t.test('AC-IMP-03-01/02: an owner gets the profile and nothing is stored', async () => {
    const owner = await member('OWNER');
    const res = await owner.post(file).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.ok(res.body.meta.correlation_id);
    const data = res.body.data;
    assert.equal(data.file_sha256, createHash('sha256').update(file).digest('hex'));
    assert.equal(data.file_bytes, Buffer.byteLength(file));
    assert.deepEqual([data.blocked, data.row_count, data.error_row_count], [true, 2, 1]);
    assert.equal(data.expected_cod_total_vnd, 450000);
    assert.deepEqual(
      data.issues.map((i: { field: string; code: string }) => `${i.field}:${i.code}`),
      ['expected_cod_vnd:INVALID', 'fee_payer:INVALID']
    );
    assert.equal(JSON.stringify(res.body).includes('secret-x'), false);
    assert.equal(await db.auditLog.count({ where: { merchant_id: owner.merchantId } }), 0);
  });

  await t.test('AC-IMP-03-03: non-CSV, non-UTF-8, oversized and off-template files', async () => {
    const owner = await member('OWNER');
    const json = await owner.post('{"a":1}', 'application/json').expect(415);
    assert.equal(json.body.error.code, 'UNSUPPORTED_MEDIA_TYPE');
    assert.ok(json.body.meta.correlation_id);
    // Malformed JSON never reaches the global JSON parser's 400 (D7).
    const broken = await owner.post('{"a":', 'application/json').expect(415);
    assert.equal(broken.body.error.code, 'UNSUPPORTED_MEDIA_TYPE');
    const latin = await owner.post(Buffer.from([0x41, 0xff, 0x0a])).expect(400);
    assert.equal(latin.body.error.fields[0].code, 'NOT_UTF8');
    const big = await owner.post('x'.repeat(FILE_LIMIT + 1)).expect(413);
    assert.equal(big.body.error.code, 'PAYLOAD_TOO_LARGE');
    const unknown = await owner.post('source_order_id,expected_cod_vnd,phone\nA,1,0901\n');
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error.fields[0].code, 'UNKNOWN_COLUMN');
    assert.equal(JSON.stringify(unknown.body).includes('phone'), false);
  });

  await t.test('AC-IMP-03-04: session and permission gate the route', async () => {
    const anonymous = await request(app.getHttpServer())
      .post(route)
      .set('Content-Type', 'text/csv')
      .send(file);
    assert.equal(anonymous.status, 401);
    assert.ok(anonymous.body.meta.correlation_id);
    const accountant = await member('ACCOUNTANT');
    const denied = await accountant.post(file).expect(403);
    assert.ok(denied.body.meta.correlation_id);
    // Access is decided before the file is looked at (D2): no file problem is answered first.
    const deniedLatin = await accountant.post(Buffer.from([0x41, 0xff, 0x0a])).expect(403);
    assert.equal(deniedLatin.body.error.code, 'FORBIDDEN');
    const anonymousBig = await request(app.getHttpServer())
      .post(route)
      .set('Content-Type', 'application/json')
      .send('x'.repeat(FILE_LIMIT + 1));
    assert.equal(anonymousBig.status, 401);
    const anonymousBroken = await request(app.getHttpServer())
      .post(route)
      .set('Content-Type', 'application/json')
      .send('{"a":');
    assert.equal(anonymousBroken.status, 401);
    const scoped = await member('WAREHOUSE');
    await scoped.post(file).expect(200);
  });
});
