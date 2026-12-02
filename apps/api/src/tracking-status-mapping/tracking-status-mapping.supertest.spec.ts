import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

const route = '/api/v1/tracking/status-mappings/resolve';

test('FEAT-TRK-03 tracking status resolution over HTTP', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), '[FAIL_CLOSED] Inject DATABASE_URL for a test database');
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
  const { applyBodyParsers } = await import('../body-parsers');
  const { TrackingStatusMappingModule } = await import('./tracking-status-mapping.module');
  const { TrackingStatusMappingService } = await import('./tracking-status-mapping.service');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [TrackingStatusMappingModule] })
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

  const day = 86_400_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  // Synthetic VIETTEL_POST versions in one of 5000 disjoint 64-day slots between the years 1001
  // and 1900, before any real version. (carrier_code, effective_from) is unique, so a concurrent
  // run that picked the same slot fails to insert and retries elsewhere.
  let start = 0;
  // A full UUID (32 hex digits) owns this run's version labels and cleanup, so concurrent runs
  // never collide on a label nor delete each other's rows. TEST-<32>-<n> fits VARCHAR(40).
  const tag = randomUUID().replaceAll('-', '');
  const merchants = [randomUUID(), randomUUID()];
  const versionIds: string[] = [];
  t.after(async () => {
    try {
      // By this run's evidence tag, so a fixture that should have been refused is removed too.
      const evidenceRef = `test:${tag}`;
      await db.trackingStatusMapping.deleteMany({ where: { version: { evidenceRef } } });
      await db.trackingStatusMappingVersion.deleteMany({ where: { evidenceRef } });
      await db.deviceSession.deleteMany({ where: { merchant_id: { in: merchants } } });
      await db.user.deleteMany({ where: { merchant_id: { in: merchants } } });
      await db.role.deleteMany({ where: { merchant_id: { in: merchants } } });
      await db.merchant.deleteMany({ where: { id: { in: merchants } } });
    } finally {
      await app.close();
    }
  });
  const version = (n: number, from: number, entries: [string, string][], source = 'synthetic') => ({
    carrierCode: 'VIETTEL_POST' as const,
    version: `TEST-${tag}-${n}`,
    effectiveFrom: new Date(from),
    source,
    evidenceRef: `test:${tag}`,
    entries: {
      create: entries.map(([rawStatus, canonicalStatus]) => ({ rawStatus, canonicalStatus })),
    },
  });
  for (let attempt = 0; versionIds.length === 0; attempt += 1) {
    const slot = Date.UTC(1001, 0, 1) + randomInt(0, 5000) * 64 * day;
    try {
      const ids = await db.$transaction(async (tx) => [
        // Version 2 drops 'Lưu kho', so version 1's mapping must not be reused after it starts.
        (
          await tx.trackingStatusMappingVersion.create({
            data: version(1, slot, [
              ['Đang giao hàng', 'OUT_FOR_DELIVERY'],
              ['Lưu kho', 'IN_TRANSIT'],
            ]),
          })
        ).id,
        (
          await tx.trackingStatusMappingVersion.create({
            data: version(2, slot + 30 * day, [['Đang giao hàng', 'OUT_FOR_DELIVERY']]),
          })
        ).id,
      ]);
      start = slot;
      versionIds.push(...ids);
    } catch (err) {
      if (attempt >= 4 || (err as { code?: string }).code !== 'P2002') throw err;
    }
  }
  async function member(merchant: string, customRoleId?: string) {
    await db.merchant.upsert({
      where: { id: merchant },
      update: {},
      create: { id: merchant, name: 'Tracking fixture', code: merchant },
    });
    const user = await db.user.create({
      data: {
        merchant_id: merchant,
        role: 'OWNER',
        status: 'active',
        full_name: 'Tracking fixture',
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
    return (query: Record<string, string | string[]>) =>
      request(app.getHttpServer()).get(route).set('Authorization', `Bearer ${token}`).query(query);
  }
  const envelope = (res: request.Response, status: number, code: string) => {
    assert.equal(res.status, status);
    assert.equal(res.body.error.code, code);
    assert.ok(res.body.meta.correlation_id);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.body.data, undefined);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
  };
  const owner = await member(merchants[0]);
  const vtp = (raw_status: string, at: number) => ({
    carrier_code: 'VIETTEL_POST',
    raw_status,
    at: iso(at),
  });

  await t.test('AC-TRK-03-05: the version in force maps; unknown raw is kept', async () => {
    const mapped = await owner(vtp('Đang giao hàng', start + day)).set('If-None-Match', '*');
    assert.equal(mapped.status, 200);
    assert.equal(mapped.headers['cache-control'], 'private, no-store');
    assert.equal(mapped.headers.etag, undefined);
    assert.equal(mapped.body.meta.correlation_id, mapped.headers['x-correlation-id']);
    assert.deepEqual(mapped.body.data, {
      carrier_code: 'VIETTEL_POST',
      raw_status: 'Đang giao hàng',
      disposition: 'MAPPED',
      canonical_status: 'OUT_FOR_DELIVERY',
      reason: null,
      mapping_version: `TEST-${tag}-1`,
      effective_from: iso(start),
      resolved_at: iso(start + day),
    });
    const stored = await owner(vtp('Lưu kho', start + 30 * day - 1));
    assert.equal(stored.body.data.canonical_status, 'IN_TRANSIT');
    // The boundary instant belongs to version 2, which no longer maps 'Lưu kho': no fallback.
    const dropped = await owner(vtp('Lưu kho', start + 30 * day));
    assert.equal(dropped.body.data.mapping_version, `TEST-${tag}-2`);
    assert.equal(dropped.body.data.disposition, 'UNMAPPED');
    assert.equal(dropped.body.data.canonical_status, null);
    assert.equal(dropped.body.data.reason, 'RAW_STATUS_NOT_MAPPED');
    for (const raw of ['đang giao hàng', 'Đang giao hàng ', 'Thất lạc?']) {
      const unknown = await owner({ ...vtp(raw, start + 31 * day), carrier_code: 'VTP' });
      assert.equal(unknown.status, 200);
      assert.equal(unknown.body.data.carrier_code, 'VIETTEL_POST');
      assert.equal(unknown.body.data.raw_status, raw);
      assert.equal(unknown.body.data.canonical_status, null);
    }
    const early = await owner(vtp('Đang giao hàng', Date.UTC(1000, 0, 1)));
    assert.equal(early.body.data.reason, 'NO_EFFECTIVE_VERSION');
    assert.equal(early.body.data.mapping_version, null);
    // Another carrier never borrows VIETTEL_POST's mapping.
    const jt = await owner({ ...vtp('Đang giao hàng', start + day), carrier_code: 'JT' });
    assert.equal(jt.body.data.reason, 'NO_EFFECTIVE_VERSION');
  });

  await t.test('AC-TRK-03-06: shops share reference data; access is enforced', async () => {
    // Platform reference data has no tenant: another shop gets the same result and no shop data.
    const other = await member(merchants[1]);
    const mine = await owner(vtp('Đang giao hàng', start + day));
    const theirs = await other(vtp('Đang giao hàng', start + day));
    assert.deepEqual(theirs.body.data, mine.body.data);
    assert.ok(!theirs.text.includes(merchants[0]) && !theirs.text.includes(merchants[1]));
    const anonymous = await request(app.getHttpServer())
      .get(route)
      .query(vtp('Đang giao hàng', start));
    envelope(anonymous, 401, 'UNAUTHENTICATED');
    const emptyRole = await db.role.create({
      data: {
        merchant_id: merchants[0],
        name: `No tracking ${tag}`,
        name_lower: `no tracking ${tag}`,
      },
    });
    const denied = await (await member(merchants[0], emptyRole.id))(vtp('Đang giao hàng', start));
    envelope(denied, 403, 'FORBIDDEN');
    assert.ok(!denied.text.includes('OUT_FOR_DELIVERY'));
  });

  await t.test('AC-TRK-03-04: invalid query or any body is a canonical 400', async () => {
    const res = await owner({ carrier_code: 'vtp', raw_status: ['a', 'b'], secret_param: 'x' });
    envelope(res, 400, 'VALIDATION_ERROR');
    assert.deepEqual(
      res.body.error.fields.map((f: { field: string; code: string }) => `${f.field}:${f.code}`),
      ['query:UNKNOWN_FIELD', 'carrier_code:INVALID_FORMAT', 'raw_status:INVALID_TYPE']
    );
    assert.ok(!res.text.includes('vtp') && !res.text.includes('secret_param'));
    for (const body of ['{"raw_status":', JSON.stringify({ raw_status: 'x'.repeat(200_000) })]) {
      const sent = await request(app.getHttpServer())
        .get(route)
        .query(vtp('x', start))
        .set('Content-Type', 'application/json')
        .send(body);
      envelope(sent, 400, 'VALIDATION_ERROR');
      assert.equal(sent.body.error.fields[0].field, 'body');
      assert.equal(sent.body.error.fields[0].code, 'NOT_ALLOWED');
    }
  });

  await t.test(
    'AC-TRK-03-07: the database refuses overlap and values outside the taxonomy',
    async () => {
      await assert.rejects(
        db.trackingStatusMappingVersion.create({ data: version(3, start, []) }),
        (err: { code?: string }) => err.code === 'P2002'
      );
      for (const [rawStatus, canonicalStatus] of [
        ['x', 'UNKNOWN'],
        ['y', 'DRAFT'],
        ['z', ''],
        ['\t\u3000 ', 'DELIVERED'],
      ]) {
        await assert.rejects(
          db.trackingStatusMapping.create({
            data: { versionId: versionIds[1], rawStatus, canonicalStatus },
          })
        );
      }
      await assert.rejects(
        db.trackingStatusMappingVersion.create({
          data: version(4, start + 63 * day, [], '\t\u00a0'),
        })
      );
      assert.equal(
        await db.trackingStatusMapping.count({ where: { versionId: { in: versionIds } } }),
        3
      );
      assert.equal(
        await db.trackingStatusMappingVersion.count({ where: { evidenceRef: `test:${tag}` } }),
        2
      );
    }
  );

  await t.test(
    'AC-TRK-03-08: an unexpected failure is a retryable 503 without detail',
    async (st) => {
      st.mock.method(app.get(TrackingStatusMappingService), 'resolve', async () => {
        throw new Error('db password=hunter2 at 10.0.0.5');
      });
      const failed = await owner(vtp('Đang giao hàng', start + day));
      envelope(failed, 503, 'SERVICE_UNAVAILABLE');
      assert.equal(failed.body.error.retryable, true);
      assert.ok(!failed.text.includes('hunter2') && !failed.text.includes('10.0.0.5'));
    }
  );
});
