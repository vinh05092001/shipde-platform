import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RateSimulationResponse, RateVersion } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const accountA = randomUUID();
const accountB = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let scopedAccountant: string;
let warehouse: string;
let otherOwner: string;
let version: RateVersion;

/** GOLD-1 of FEAT-RATE-02, the rule set of the golden examples. */
const gold1 = {
  carrier_account_id: accountA,
  service_code: 'STANDARD',
  effective_from: '2027-01-01',
  effective_to: null,
  source_reference: 'Phu luc 2, trang 3, muc 2.1',
  volumetric_divisor: 5000,
  weight_rounding_step_g: 500,
  vat_rate_bps: 800,
  prices_include_vat: false,
  vat_rounding: 'HALF_UP',
  zones: [
    {
      zone: 'INTRA_PROVINCE',
      brackets: [
        { up_to_g: 500, fee_vnd: 15000 },
        { up_to_g: 1000, fee_vnd: 18000 },
        { up_to_g: 2000, fee_vnd: 22000 },
      ],
      extra_step: { step_g: 500, fee_vnd: 2500 },
    },
    {
      zone: 'INTER_REGION',
      brackets: [
        { up_to_g: 500, fee_vnd: 30000 },
        { up_to_g: 1000, fee_vnd: 35000 },
      ],
      extra_step: null,
    },
  ],
};

async function session(merchant: string, role: RoleEnum, carrierScopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Rate simulation fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      carrier_account_scopes: carrierScopes,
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

const GX03 = 'zone=INTRA_PROVINCE&actual_weight_g=3200&length_cm=10&width_cm=10&height_cm=10';
const simulate = (token: string | null, id: string, query = GX03) => {
  const req = request(app.getHttpServer()).get(`/api/v1/rates/versions/${id}/simulation?${query}`);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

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
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Rate simulation Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Rate simulation shop' })),
  });
  await db.carrierAccount.createMany({
    data: [accountA, accountB].map((id) => ({
      id,
      merchant_id: shop,
      carrier_code: 'GHN' as const,
      label: `Rate simulation fixture ${id}`,
      encrypted_credentials: 'fixture',
    })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT', ['*']);
  scopedAccountant = await session(shop, 'ACCOUNTANT', [accountB]);
  warehouse = await session(shop, 'WAREHOUSE', ['*']);
  otherOwner = await session(other, 'OWNER');
  const created = await request(app.getHttpServer())
    .post('/api/v1/rates/versions')
    .set('Authorization', `Bearer ${owner}`)
    .send(gold1);
  assert.equal(created.status, 201);
  version = created.body.data;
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

test('AC-RATE-05-01 a viewer reproduces GX-03 with every step and the version used', async () => {
  const audits = () => db.auditLog.count({ where: { merchant_id: shop } });
  const before = [
    await db.rateContractVersion.count({ where: { merchant_id: shop } }),
    await audits(),
  ];
  const res = await simulate(accountant, version.id);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data } = res.body as RateSimulationResponse;
  assert.deepEqual(data.rate_version, version);
  assert.deepEqual(data.input, {
    zone: 'INTRA_PROVINCE',
    actual_weight_g: 3200,
    dimensions_cm: { length: 10, width: 10, height: 10 },
  });
  assert.deepEqual(data.calculation, {
    outcome: 'CALCULATED',
    incomplete_reason: null,
    volumetric_g: 200,
    chargeable_g: 3200,
    rounded_g: 3500,
    bracket: { up_to_g: 2000, fee_vnd: 22000 },
    extra_steps: { step_g: 500, fee_vnd: 2500, count: 3 },
    fee_vnd: 29500,
    pre_tax_vnd: 29500,
    vat_vnd: 2360,
    total_vnd: 31860,
  });
  const again = await simulate(owner, version.id);
  assert.deepEqual(again.body.data, data, 'the same version and example give the same answer');
  const afterCounts = [
    await db.rateContractVersion.count({ where: { merchant_id: shop } }),
    await audits(),
  ];
  assert.deepEqual(afterCounts, before, 'a simulation writes nothing');
});

test('AC-RATE-05-02 GX-04 is data-incomplete over HTTP with no amount', async () => {
  const res = await simulate(owner, version.id, 'zone=INTER_REGION&actual_weight_g=1400');
  assert.equal(res.status, 200);
  const calc = (res.body as RateSimulationResponse).data.calculation;
  assert.equal(calc.outcome, 'DATA_INCOMPLETE');
  assert.equal(calc.incomplete_reason, 'ABOVE_LAST_BRACKET');
  assert.equal(calc.total_vnd, null);
});

test('AC-RATE-05-05 an invalid query is 400 by field name without echoing it', async () => {
  const unknown = await simulate(owner, version.id, `${GX03}&note=0901234567`);
  denied(unknown, 400, 'VALIDATION_ERROR');
  assert.deepEqual(unknown.body.error.fields[0].field, 'query');
  assert.ok(!JSON.stringify(unknown.body).includes('0901234567'));
  const repeated = await simulate(owner, version.id, `${GX03}&actual_weight_g=1`);
  assert.equal(repeated.body.error.fields[0].code, 'DUPLICATE_KEY');
  const decimal = await simulate(owner, version.id, 'zone=INTRA_PROVINCE&actual_weight_g=3.2e3');
  assert.equal(decimal.body.error.fields[0].field, 'actual_weight_g');
});

test('AC-RATE-05-06 sessions, grants and tenants are enforced; every hidden id is one 404', async () => {
  denied(await simulate(null, version.id), 401, 'UNAUTHENTICATED');
  denied(await simulate(warehouse, version.id), 403, 'FORBIDDEN');
  for (const [token, id] of [
    [otherOwner, version.id],
    [scopedAccountant, version.id],
    [owner, randomUUID()],
    [owner, 'not-a-uuid'],
    [owner, '%FF'],
  ] as const)
    denied(await simulate(token, id), 404, 'NOT_FOUND');
  // The version is resolved before the query: another shop learns nothing from a bad query.
  denied(await simulate(otherOwner, version.id, 'bogus=1'), 404, 'NOT_FOUND');
});
