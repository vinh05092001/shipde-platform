import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/admin/tracking-status-mappings/versions';
const day = 86_400_000;

test('FEAT-TRK-03 A2 publish a status mapping version over HTTP', async (t) => {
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

  const tag = randomUUID().replaceAll('-', '');
  const evidence = `test:${tag}`;
  const users: string[] = [];
  const merchants: string[] = [];
  t.after(async () => {
    try {
      const ids = (
        await db.trackingStatusMappingVersion.findMany({
          where: { evidenceRef: evidence },
          select: { id: true },
        })
      ).map((v) => v.id);
      await db.auditLog.deleteMany({ where: { merchant_id: null, entity_id: { in: ids } } });
      await db.trackingStatusMapping.deleteMany({ where: { versionId: { in: ids } } });
      await db.trackingStatusMappingVersion.deleteMany({ where: { id: { in: ids } } });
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
    return (body: unknown) =>
      request(app.getHttpServer())
        .post(route)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/json')
        .send(typeof body === 'string' ? body : JSON.stringify(body));
  }
  const admin = await login('PLATFORM_ADMIN');
  // A synthetic JT start after any existing JT version (D11), far in the future.
  const latest = await db.trackingStatusMappingVersion.findFirst({
    where: { carrierCode: 'JT' },
    orderBy: { effectiveFrom: 'desc' },
  });
  const from =
    Math.max(Date.now(), latest?.effectiveFrom.getTime() ?? 0) + (365 + randomInt(0, 9000)) * day;
  const publication = (n: number, start: number, entries: [string, string][]) => ({
    carrier_code: 'JT',
    version: `TEST-${tag}-${n}`,
    effective_from: new Date(start).toISOString(),
    source: 'synthetic',
    evidence_ref: evidence,
    entries: entries.map(([raw_status, canonical_status]) => ({ raw_status, canonical_status })),
  });
  const stored = () => db.trackingStatusMappingVersion.count({ where: { evidenceRef: evidence } });

  await t.test(
    'AC-TRK-03-09: an operator publishes once; the version and audit row persist',
    async () => {
      const res = await admin(publication(1, from, [['Đang giao', 'OUT_FOR_DELIVERY']]));
      assert.equal(res.status, 201);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.equal(res.headers.etag, undefined);
      assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
      assert.equal(res.body.data.effective_from, new Date(from).toISOString());
      assert.deepEqual(res.body.data.entries, [
        { raw_status: 'Đang giao', canonical_status: 'OUT_FOR_DELIVERY' },
      ]);
      const audit = await db.auditLog.findMany({ where: { entity_id: res.body.data.id } });
      assert.equal(audit.length, 1);
      assert.equal(audit[0].action, 'TRACKING_STATUS_MAPPING_VERSION_PUBLISHED');
      assert.equal(audit[0].merchant_id, null);
      // Repeated start, or a start before the latest: 409 and nothing stored.
      for (const [n, start] of [
        [2, from],
        [3, from - day],
      ] as const) {
        const again = await admin(publication(n, start, [['x', 'DELIVERED']]));
        assert.equal(again.status, 409);
        assert.equal(again.body.error.code, 'MAPPING_VERSION_CONFLICT');
      }
      const outside = await admin(publication(4, from + day, [['x', 'UNKNOWN']]));
      assert.equal(outside.status, 400);
      assert.equal(outside.body.error.fields[0].field, 'entries[0].canonical_status');
      assert.equal(await stored(), 1);
    }
  );

  await t.test('AC-TRK-03-09: only a platform operator publishes; bodies are bounded', async () => {
    const owner = await login('OWNER');
    const denied = await owner(publication(5, from + 2 * day, [['y', 'DELIVERED']]));
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
    const anonymous = await request(app.getHttpServer()).post(route).send({});
    assert.equal(anonymous.status, 401);
    const huge = await admin(JSON.stringify({ source: 'x'.repeat(1024 * 1024 + 1) }));
    assert.equal(huge.status, 413);
    assert.equal(huge.body.error.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(await stored(), 1);
  });

  await t.test(
    'AC-TRK-03-09: the migration published the CAR-01 GHN and GHTK baseline',
    async () => {
      for (const [carrier, count] of [
        ['GHN', 17],
        ['GHTK', 15],
      ] as const) {
        const v = await db.trackingStatusMappingVersion.findUnique({
          where: { carrierCode_version: { carrierCode: carrier, version: 'CAR-01-2026-10-31' } },
          include: { entries: true },
        });
        assert.ok(v, carrier);
        assert.equal(v.entries.length, count);
        assert.equal(await db.auditLog.count({ where: { entity_id: v.id } }), 1);
      }
    }
  );
});
