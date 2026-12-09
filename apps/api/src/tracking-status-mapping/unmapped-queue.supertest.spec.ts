import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/admin/tracking-status-mappings/unmapped-statuses';

test('FEAT-TRK-03 A3 list the unmapped status queue over HTTP', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true' (D8).
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), '[FAIL_CLOSED] Inject DATABASE_URL for a test database');
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { applyBodyParsers } = await import('../body-parsers');
  const { TrackingStatusMappingModule } = await import('./tracking-status-mapping.module');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [TrackingStatusMappingModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();

  // Queue rows unique to this run (UNIQUE carrier_code, raw_status); cleanup deletes only these.
  const tag = randomUUID().replaceAll('-', '');
  const older = `test-${tag}-older`;
  const newer = `test-${tag}-newer`;
  // 120 code points: storable (VARCHAR(128)) but longer than any mapping key (100).
  const long = `test-${tag}-`.padEnd(120, 'x');
  const queued = [older, newer, long];
  const users: string[] = [];
  const merchants: string[] = [];
  t.after(async () => {
    try {
      await db.trackingUnmappedStatus.deleteMany({
        where: { carrier_code: 'VIETTEL_POST', raw_status: { in: queued } },
      });
      await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.merchant.deleteMany({ where: { id: { in: merchants } } });
    } finally {
      await app.close();
      for (const [name, value] of [
        ['DATABASE_URL', inherited.url],
        ['AUTH_TOKEN_SECRET', inherited.key],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  async function login(role: RoleEnum) {
    let merchant_id: string | null = null;
    if (role !== 'PLATFORM_ADMIN') {
      merchant_id = randomUUID();
      merchants.push(merchant_id);
      await db.merchant.create({ data: { id: merchant_id, name: 'Mapping', code: merchant_id } });
    }
    const user = await db.user.create({
      data: { merchant_id, role, status: 'active', full_name: 'Mapping', password_hash: 'x' },
    });
    users.push(user.id);
    const sid = randomUUID();
    const claims = {
      sub: user.id,
      sid,
      ...(merchant_id && { mid: merchant_id }),
      role,
      st: 'ACTIVE',
    };
    const { token } = signAccessToken(claims, signingKey, 300);
    await db.deviceSession.create({
      data: {
        id: sid,
        merchant_id,
        user_id: user.id,
        device_id: sid,
        status: 'ACTIVE',
        ...(role === 'PLATFORM_ADMIN' && merchant_id === null
          ? { auth_assurance: 'MFA' as const, mfa_verified_at: new Date() }
          : {}),
        expires_at: new Date(Date.now() + 300_000),
        last_active_at: new Date(),
        session_token_hash: createHash('sha256').update(token).digest('hex'),
      },
    });
    return (query: string) =>
      request(app.getHttpServer()).get(`${route}${query}`).set('Authorization', `Bearer ${token}`);
  }

  // Seen in the far future, so these rows lead the VIETTEL_POST queue whatever else it holds.
  // Every row satisfies the CHECKs: last_seen_at >= first_seen_at, seen_count >= 1, known reason.
  const seen = (year: number) => new Date(`${year}-01-01T00:00:00.000Z`);
  await db.trackingUnmappedStatus.createMany({
    data: [
      { raw: older, at: seen(9001), count: 2 },
      { raw: newer, at: seen(9003), count: 5 },
      { raw: long, at: seen(9002), count: 1 },
    ].map((r) => ({
      carrier_code: 'VIETTEL_POST' as const,
      raw_status: r.raw,
      first_seen_at: seen(9000),
      last_seen_at: r.at,
      seen_count: r.count,
      last_reason: 'NO_EFFECTIVE_VERSION',
    })),
  });
  const admin = await login('PLATFORM_ADMIN');

  await t.test('AC-TRK-03-13: an operator lists one carrier newest seen first', async () => {
    const res = await admin('?carrier_code=VTP&page_size=3');
    assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.body.meta.carrier_code, 'VIETTEL_POST');
    assert.equal(res.body.meta.page_size, 3);
    assert.ok(res.body.meta.total >= 3);
    const rows = res.body.data as {
      raw_status: string;
      seen_count: number;
      first_seen_at: string;
      current: { disposition: string; canonical_status: null; raw_status: string };
    }[];
    assert.deepEqual(
      rows.map((r) => r.raw_status),
      [newer, long, older]
    );
    assert.equal(rows[0].seen_count, 5);
    assert.equal(rows[0].first_seen_at, '9000-01-01T00:00:00.000Z');
    for (const r of rows) {
      // These raw statuses are no key of any version: UNMAPPED, raw kept, never guessed.
      assert.equal(r.current.disposition, 'UNMAPPED');
      assert.equal(r.current.canonical_status, null);
      assert.equal(r.current.raw_status, r.raw_status);
    }
    assert.ok(!JSON.stringify(res.body).includes('merchant'));
    const next = await admin('?carrier_code=VIETTEL_POST&page=2&page_size=2');
    assert.equal(next.status, 200);
    assert.equal(next.body.data[0].raw_status, older);
  });

  await t.test('AC-TRK-03-14: only an operator reads; queries and bodies are checked', async () => {
    const owner = await login('OWNER');
    const denied = await owner('?page=0');
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
    assert.ok(!JSON.stringify(denied.body).includes(tag));
    const anonymous = await request(app.getHttpServer()).get(route);
    assert.equal(anonymous.status, 401);
    const bad = await admin('?page=0&carrier_code=GHN&carrier_code=GHTK&secret0912345678=1');
    assert.equal(bad.status, 400);
    assert.deepEqual(
      bad.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
      [
        ['query', 'UNKNOWN_FIELD'],
        ['carrier_code', 'INVALID_TYPE'],
        ['page', 'INVALID_FORMAT'],
      ]
    );
    assert.ok(!JSON.stringify(bad.body).includes('0912345678'));
    // A body is refused before authentication, even without a session.
    const body = await request(app.getHttpServer())
      .get(route)
      .set('Content-Type', 'application/json')
      .send('{"x":1}');
    assert.equal(body.status, 400);
    assert.equal(body.body.error.fields[0].field, 'body');
    assert.equal(body.body.error.fields[0].code, 'NOT_ALLOWED');
  });
});
