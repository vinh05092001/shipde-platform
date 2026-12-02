import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

const route = '/api/v1/addresses/normalize/preview';

test('FEAT-ADR-01 normalize preview over HTTP', async (t) => {
  // CI and the isolated ai:check inject a throwaway database. Never fall back to .env.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
  // Config validation and PrismaService read the URL from the environment, so bind it before
  // the application is imported, and restore the caller's values afterwards.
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
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { AddressesModule } = await import('./addresses.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [AddressesModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  // Production order (main.ts): body parsers first, then the correlation middleware.
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;
  const merchant = randomUUID();
  t.after(async () => {
    try {
      await db.deviceSession.deleteMany({ where: { merchant_id: merchant } });
      await db.user.deleteMany({ where: { merchant_id: merchant } });
      await db.role.deleteMany({ where: { merchant_id: merchant } });
      await db.merchant.deleteMany({ where: { id: merchant } });
    } finally {
      await app.close();
    }
  });
  await db.merchant.create({ data: { id: merchant, name: 'Address fixture', code: merchant } });

  async function member(customRoleId?: string) {
    const user = await db.user.create({
      data: {
        merchant_id: merchant,
        role: 'OWNER',
        status: 'active',
        full_name: 'Address fixture',
        password_hash: randomUUID(),
        custom_role_id: customRoleId,
      },
    });
    const sid = randomUUID();
    const { token } = signAccessToken(
      { sub: user.id, sid, mid: merchant, role: 'OWNER', st: 'ACTIVE' },
      signingKey,
      300
    );
    await db.deviceSession.create({
      data: {
        id: sid,
        merchant_id: merchant,
        user_id: user.id,
        device_id: randomUUID(),
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    // A string is sent as the raw body, so malformed JSON reaches the parser unchanged.
    return (body: unknown, type = 'application/json') =>
      request(app.getHttpServer())
        .post(route)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', type)
        .send(typeof body === 'string' ? body : JSON.stringify(body));
  }
  const envelope = (res: request.Response, status: number, code: string) => {
    assert.equal(res.status, status);
    assert.equal(res.body.error.code, code);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.ok(res.body.meta.correlation_id);
    assert.equal(res.body.data, undefined);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.ok(!res.text.includes('Bến Nghé'));
  };
  const owner = await member();

  await t.test(
    'AC-ADR-01-06: an authorized shop user previews an abbreviated address',
    async () => {
      const res = await owner({ province: 'Tp HCM', district: 'Q.1', ward: 'P. Bến Nghé' });
      assert.equal(res.status, 200);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
      assert.deepEqual(res.body.data, {
        status: 'MATCHED',
        requires_confirmation: false,
        unmatched_level: null,
        candidates: [
          {
            province: { code: '79', name: 'Thành phố Hồ Chí Minh' },
            district: { code: '760', name: 'Quận 1' },
            ward: { code: '26740', name: 'Phường Bến Nghé' },
          },
        ],
        reference_version: 'A1-SEED-1',
      });
      const ambiguous = await owner({ province: 'HCM', ward: 'P.2' }).expect(200);
      assert.equal(ambiguous.body.data.status, 'AMBIGUOUS');
      assert.equal(ambiguous.body.data.requires_confirmation, true);
      assert.equal(ambiguous.body.data.candidates.length, 2);
      // A preview writes nothing.
      assert.equal(await db.auditLog.count({ where: { merchant_id: merchant } }), 0);
    }
  );

  await t.test(
    'AC-ADR-01-07: no session gives 401 and a missing capability gives 403',
    async () => {
      const anonymous = await request(app.getHttpServer())
        .post(route)
        .send({ province: 'HCM', ward: 'Bến Nghé' });
      envelope(anonymous, 401, 'UNAUTHENTICATED');
      const emptyRole = await db.role.create({
        data: { merchant_id: merchant, name: 'No order access', name_lower: 'no order access' },
      });
      const denied = await (await member(emptyRole.id))({ province: 'HCM', ward: 'Bến Nghé' });
      envelope(denied, 403, 'FORBIDDEN_PERMISSION_REQUIRED');
    }
  );

  await t.test('AC-ADR-01-08: an invalid body gives 400 with field errors', async () => {
    const res = await owner({ district: 'Q1', street: '1 Lê Lợi' });
    envelope(res, 400, 'VALIDATION_ERROR');
    assert.deepEqual(
      res.body.error.fields.map((f: { field: string; code: string }) => `${f.field}:${f.code}`),
      ['body:UNKNOWN_FIELD', 'province:REQUIRED']
    );
    const nullWard = await owner({ province: 'HCM', ward: null });
    envelope(nullWard, 400, 'VALIDATION_ERROR');
    assert.deepEqual(nullWard.body.error.fields[0].field, 'ward');
    // Parser-level rejections keep the canonical envelope and never echo the submitted text.
    for (const [body, type, field] of [
      ['{"province":"Bến Nghé"', 'application/json', 'body:INVALID_JSON'],
      ['province=Bến Nghé', 'text/plain', 'body:INVALID_JSON'],
      ['null', 'application/json', 'body:INVALID_TYPE'],
      ['"Bến Nghé"', 'application/json', 'body:INVALID_TYPE'],
    ]) {
      const rejected = await owner(body, type);
      envelope(rejected, 400, 'VALIDATION_ERROR');
      assert.deepEqual(
        rejected.body.error.fields.map(
          (f: { field: string; code: string }) => `${f.field}:${f.code}`
        ),
        [field],
        body
      );
    }
    await owner({ province: 'HCM' }).expect(200);
  });
});
