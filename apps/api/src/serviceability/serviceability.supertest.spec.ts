import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { ProbeAnswer, ProbeOutcome, ProbeRequest } from './serviceability-probe';

const route = '/api/v1/shipping-options/serviceability';
const valid = {
  origin: { province_code: '79', district_code: '760', ward_code: '26740' },
  destination: { province_code: '01', district_code: '001', ward_code: '00004' },
  parcel: { weight_g: 1200 },
  cod_amount_vnd: 500_000,
  goods_categories: ['GENERAL'],
};

/** A PostgreSQL URL with a host and one non-empty database name; else fails closed (D9). */
function isDatabaseUrl(raw: string | undefined): raw is string {
  if (!raw || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return false;
  if (url.hostname === '') return false;
  const segment = url.pathname.slice(1);
  let database: string;
  try {
    database = decodeURIComponent(segment);
  } catch {
    return false;
  }
  return database !== '' && !segment.includes('/') && !database.includes('/');
}

test('FEAT-AVL-01 serviceability check over HTTP', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(isDatabaseUrl(url), '[FAIL_CLOSED] Inject DATABASE_URL for a test database');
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
  const { SEED_CARRIERS, SEED_CARRIER_SERVICES } = await import('@shipde/testkit');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { applyBodyParsers } = await import('../body-parsers');
  const { SERVICEABILITY_PROBE } = await import('./serviceability-probe');
  const { ServiceabilityModule } = await import('./serviceability.module');

  // The carrier answer per service code; a test changes it between requests.
  const answers: Record<string, ProbeOutcome> = {};
  const asked: string[] = [];
  const probe = {
    check: (r: ProbeRequest, reply: ProbeAnswer) => {
      asked.push(r.account.id);
      reply(answers[r.service.code] ?? { kind: 'NOT_CONNECTED' });
    },
  };
  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [ServiceabilityModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .overrideProvider(SERVICEABILITY_PROBE)
    .useValue(probe)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;
  const merchants = [randomUUID(), randomUUID()];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.carrierAccount.deleteMany({ where: { merchant_id } });
      await db.deviceSession.deleteMany({ where: { merchant_id } });
      await db.user.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: merchant_id } });
    } finally {
      await app.close();
    }
  });

  // Shared catalog rows are created when missing and never changed.
  for (const c of SEED_CARRIERS.filter((s) => s.code === 'GHN' || s.code === 'GHTK')) {
    const { id, catalog_revision, code, name, logo_url, is_active, evidence_level } = c;
    const carrier = await db.carrier.upsert({
      where: { catalogRevision_code: { catalogRevision: catalog_revision, code } },
      update: {},
      create: {
        id,
        catalogRevision: catalog_revision,
        code,
        name,
        logoUrl: logo_url,
        isActive: is_active,
        evidenceLevel: evidence_level,
        description: c.description,
      },
    });
    for (const s of SEED_CARRIER_SERVICES.filter((x) => x.carrier_code === code)) {
      await db.carrierService.upsert({
        where: {
          catalogRevision_carrierCode_code: {
            catalogRevision: s.catalog_revision,
            carrierCode: s.carrier_code,
            code: s.code,
          },
        },
        update: {},
        create: {
          id: s.id,
          carrierId: carrier.id,
          catalogRevision: s.catalog_revision,
          carrierCode: s.carrier_code,
          code: s.code,
          name: s.name,
          serviceType: s.service_type,
          description: s.description,
          isActive: s.is_active,
          evidenceLevel: s.evidence_level,
          sourceRevision: s.source_revision,
        },
      });
    }
  }

  const [shopA, shopB] = merchants;
  for (const id of merchants)
    await db.merchant.create({ data: { id, name: 'Serviceability fixture', code: id } });
  const account = (merchant_id: string, carrier_code: 'GHN' | 'GHTK', status: string) =>
    db.carrierAccount.create({
      data: {
        merchant_id,
        carrier_code,
        label: `avl-${randomUUID()}`,
        encrypted_credentials: 'vault:fixture',
        status,
        environment: 'sandbox',
        permission_profile: 'OBSERVE',
      },
    });
  const ghnA = await account(shopA, 'GHN', 'ACTIVE');
  const ghtkA = await account(shopA, 'GHTK', 'TESTING');
  const ghnB = await account(shopB, 'GHN', 'ACTIVE');

  async function member(merchant: string, role: RoleEnum = 'OWNER') {
    const user = await db.user.create({
      data: {
        merchant_id: merchant,
        role,
        status: 'active',
        full_name: 'Serviceability fixture',
        password_hash: randomUUID(),
      },
    });
    const sid = randomUUID();
    const { token } = signAccessToken(
      { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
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
    // A string is sent as the raw body, so malformed JSON reaches the reader unchanged.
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
  };
  type Option = { carrier_account_id: string; service_code: string; availability: string };
  const view = (res: request.Response) =>
    (res.body.data.options as Option[]).map((o) =>
      [o.carrier_account_id, o.service_code, o.availability].join(' ')
    );
  const ownerA = await member(shopA);

  await t.test(
    'AC-AVL-01-09: carrier answers map to AVAILABLE, UNSUPPORTED or UNKNOWN_ERROR',
    async () => {
      answers.GHN_STANDARD = { kind: 'SUPPORTED' };
      answers.GHN_FAST = { kind: 'TIMEOUT' };
      const res = await ownerA(valid);
      assert.equal(res.status, 200);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
      assert.deepEqual(view(res), [
        `${ghnA.id} GHN_FAST UNKNOWN_ERROR`,
        `${ghnA.id} GHN_STANDARD AVAILABLE`,
        `${ghtkA.id} GHTK_FAST ACCOUNT_ACTION_REQUIRED`,
        `${ghtkA.id} GHTK_STANDARD ACCOUNT_ACTION_REQUIRED`,
      ]);
      assert.deepEqual(res.body.data.options[0].reasons, [{ code: 'CARRIER_TIMEOUT' }]);
      assert.match(res.body.data.options[1].input_hash, /^[0-9a-f]{64}$/);
      answers.GHN_STANDARD = { kind: 'REJECTED' };
      const rejected = await ownerA(valid).expect(200);
      assert.equal(view(rejected)[1], `${ghnA.id} GHN_STANDARD UNSUPPORTED`);
      // A local rule decides without asking the carrier.
      asked.length = 0;
      const cod = await ownerA({ ...valid, cod_amount_vnd: 60_000_000 }).expect(200);
      assert.equal(view(cod)[1], `${ghnA.id} GHN_STANDARD UNSUPPORTED`);
      assert.deepEqual(cod.body.data.options[1].reasons, [{ code: 'COD_LIMIT_EXCEEDED' }]);
      assert.deepEqual(asked, []);
      assert.equal(await db.auditLog.count({ where: { merchant_id: shopA } }), 0);
    }
  );

  await t.test(
    'AC-AVL-01-10: only accounts in the caller shop and scope are evaluated',
    async () => {
      const ownerB = await member(shopB);
      const fromB = await ownerB(valid).expect(200);
      const ids = new Set((fromB.body.data.options as Option[]).map((o) => o.carrier_account_id));
      assert.deepEqual([...ids], [ghnB.id]);
      const fromA = await ownerA(valid).expect(200);
      assert.ok(!fromA.text.includes(ghnB.id));
      // An operator without carrier account grants sees no account (empty scope denies).
      const operator = await member(shopA, 'OPS_CSKH');
      const scoped = await operator(valid).expect(200);
      assert.deepEqual(scoped.body.data.options, []);
    }
  );

  await t.test('AC-AVL-01-11: no session is 401 and a missing capability is 403', async () => {
    const anonymous = await request(app.getHttpServer()).post(route).send(valid);
    envelope(anonymous, 401, 'UNAUTHENTICATED');
    const warehouse = await member(shopA, 'WAREHOUSE');
    envelope(await warehouse(valid), 403, 'FORBIDDEN');
  });

  await t.test('AC-AVL-01-12: invalid bodies are 400 or 413 without echoing input', async () => {
    const res = await ownerA({ ...valid, destination: { province_code: 'Hà Nội' }, note: 'x' });
    envelope(res, 400, 'VALIDATION_ERROR');
    assert.deepEqual(
      res.body.error.fields.map((f: { field: string; code: string }) => `${f.field}:${f.code}`),
      ['body:UNKNOWN_FIELD', 'destination.province_code:INVALID_FORMAT']
    );
    assert.ok(!res.text.includes('Hà Nội'));
    for (const [body, type, field] of [
      ['{"origin":', 'application/json', 'body:INVALID_JSON'],
      ['origin=79', 'text/plain', 'body:INVALID_JSON'],
      ['null', 'application/json', 'body:INVALID_TYPE'],
    ]) {
      const rejected = await ownerA(body, type);
      envelope(rejected, 400, 'VALIDATION_ERROR');
      assert.equal(
        `${rejected.body.error.fields[0].field}:${rejected.body.error.fields[0].code}`,
        field
      );
    }
    const big = await ownerA({ ...valid, padding: 'x'.repeat(17 * 1024) });
    envelope(big, 413, 'PAYLOAD_TOO_LARGE');
    await ownerA(valid).expect(200);
  });
});
