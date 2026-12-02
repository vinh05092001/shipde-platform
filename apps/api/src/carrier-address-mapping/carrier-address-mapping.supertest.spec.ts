import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

const route = '/api/v1/carrier-address-mappings/resolve';

test('FEAT-ADR-02 carrier address resolution over HTTP', async (t) => {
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
  const { CarrierAddressMappingModule } = await import('./carrier-address-mapping.module');
  const { CarrierAddressMappingService } = await import('./carrier-address-mapping.service');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [CarrierAddressMappingModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;

  const day = 86_400_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  // Synthetic JT versions in 64-day slots between the years 1001 and 1900, before any real
  // version. Each run owns one slot: (carrier_code, effective_from) is unique, so a concurrent run
  // that picked the same slot fails to insert and retries elsewhere, and slots never overlap.
  let start = 0;
  const tag = randomUUID().slice(0, 8);
  const merchants = [randomUUID(), randomUUID()];
  const versionIds: string[] = [];
  t.after(async () => {
    try {
      await db.carrierAddressMapping.deleteMany({ where: { versionId: { in: versionIds } } });
      await db.carrierAddressMappingVersion.deleteMany({ where: { id: { in: versionIds } } });
      await db.deviceSession.deleteMany({ where: { merchant_id: { in: merchants } } });
      await db.user.deleteMany({ where: { merchant_id: { in: merchants } } });
      await db.role.deleteMany({ where: { merchant_id: { in: merchants } } });
      await db.merchant.deleteMany({ where: { id: { in: merchants } } });
    } finally {
      await app.close();
    }
  });
  for (let attempt = 0; versionIds.length === 0; attempt += 1) {
    const slot = Date.UTC(1001, 0, 1) + randomInt(0, 5000) * 64 * day;
    try {
      const ids = await db.$transaction(async (tx) => {
        const created: string[] = [];
        for (const [n, from, to] of [
          [1, slot, slot + 30 * day],
          [2, slot + 30 * day, slot + 60 * day],
        ] as const) {
          const version = await tx.carrierAddressMappingVersion.create({
            data: {
              carrierCode: 'JT',
              version: `TEST-${tag}-${n}`,
              effectiveFrom: new Date(from),
              effectiveTo: new Date(to),
              source: 'synthetic supertest fixture',
              evidenceRef: `test:${tag}`,
              entries: {
                create: [
                  { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: `P79-v${n}` },
                  { level: 'DISTRICT', canonicalCode: '760', carrierIdentifier: `D760-v${n}` },
                  // Version 2 drops the ward, so the earlier identifier must not be reused.
                  ...(n === 1
                    ? [
                        {
                          level: 'WARD' as const,
                          canonicalCode: '26740',
                          carrierIdentifier: 'W26740-v1',
                        },
                      ]
                    : []),
                ],
              },
            },
          });
          created.push(version.id);
        }
        return created;
      });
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
      create: { id: merchant, name: 'Mapping fixture', code: merchant },
    });
    const user = await db.user.create({
      data: {
        merchant_id: merchant,
        role: 'OWNER',
        status: 'active',
        full_name: 'Mapping fixture',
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
  };
  const owner = await member(merchants[0]);
  const full = {
    carrier_code: 'JT',
    province_code: '79',
    district_code: '760',
    ward_code: '26740',
  };

  await t.test('AC-ADR-02-05: the version effective at `at` is selected', async () => {
    const v1 = await owner({ ...full, at: iso(start + day) });
    assert.equal(v1.status, 200);
    assert.equal(v1.headers['cache-control'], 'private, no-store');
    assert.equal(v1.body.meta.correlation_id, v1.headers['x-correlation-id']);
    assert.deepEqual(v1.body.data, {
      status: 'MAPPED',
      reason: null,
      unmapped_level: null,
      carrier_code: 'JT',
      mapping_version: `TEST-${tag}-1`,
      effective_from: iso(start),
      effective_to: iso(start + 30 * day),
      source: 'synthetic supertest fixture',
      resolved_at: iso(start + day),
      province: { canonical_code: '79', carrier_identifier: 'P79-v1' },
      district: { canonical_code: '760', carrier_identifier: 'D760-v1' },
      ward: { canonical_code: '26740', carrier_identifier: 'W26740-v1' },
    });
    // The boundary instant belongs to the later version (ranges are [from, to)).
    const v2 = await owner({ ...full, at: iso(start + 30 * day) });
    assert.equal(v2.body.data.mapping_version, `TEST-${tag}-2`);
    assert.equal(v2.body.data.district.carrier_identifier, 'D760-v2');
    assert.equal(v2.body.data.status, 'NOT_MAPPED');
    assert.equal(v2.body.data.reason, 'CODE_NOT_MAPPED');
    assert.equal(v2.body.data.unmapped_level, 'WARD');
    assert.equal(v2.body.data.ward.carrier_identifier, null);
    for (const at of [iso(start - 1), iso(start + 60 * day)]) {
      const none = await owner({ ...full, at });
      assert.equal(none.body.data.reason, 'NO_EFFECTIVE_VERSION', at);
      assert.equal(none.body.data.mapping_version, null);
    }
    // Another carrier never borrows JT's mapping.
    const ghn = await owner({ ...full, carrier_code: 'GHN', at: iso(start + day) });
    assert.equal(ghn.body.data.reason, 'NO_EFFECTIVE_VERSION');
  });

  await t.test('AC-ADR-02-06: shops share reference data; access is enforced', async () => {
    // Platform reference data has no tenant: another shop gets the same result and no shop data.
    const other = await member(merchants[1]);
    const mine = await owner({ ...full, at: iso(start + day) });
    const theirs = await other({ ...full, at: iso(start + day) });
    assert.deepEqual(theirs.body.data, mine.body.data);
    assert.ok(!theirs.text.includes(merchants[0]) && !theirs.text.includes(merchants[1]));
    const anonymous = await request(app.getHttpServer()).get(route).query(full);
    envelope(anonymous, 401, 'UNAUTHENTICATED');
    const emptyRole = await db.role.create({
      data: { merchant_id: merchants[0], name: 'No order access', name_lower: 'no order access' },
    });
    const denied = await (await member(merchants[0], emptyRole.id))(full);
    envelope(denied, 403, 'FORBIDDEN');
  });

  await t.test('AC-ADR-02-07: invalid query is 400, unexpected failure 500', async (st) => {
    const res = await owner({ carrier_code: 'VTP', province_code: ['79', '01'], street: 'x' });
    envelope(res, 400, 'VALIDATION_ERROR');
    assert.deepEqual(
      res.body.error.fields.map((f: { field: string; code: string }) => `${f.field}:${f.code}`),
      ['query:UNKNOWN_FIELD', 'carrier_code:INVALID_FORMAT', 'province_code:INVALID_TYPE']
    );
    assert.ok(!res.text.includes('VTP') && !res.text.includes('street'));
    const corrected = await owner({ carrier_code: 'JT', province_code: '79' });
    assert.equal(corrected.status, 200);
    // An unexpected failure behind the controller becomes the canonical 500 without detail.
    st.mock.method(app.get(CarrierAddressMappingService), 'resolve', async () => {
      throw new Error('db password=hunter2 at 10.0.0.5');
    });
    const failed = await owner({ ...full, at: iso(start + day) });
    envelope(failed, 500, 'INTERNAL_ERROR');
    assert.equal(failed.body.error.retryable, true);
    assert.ok(!failed.text.includes('hunter2') && !failed.text.includes('10.0.0.5'));
  });
});
