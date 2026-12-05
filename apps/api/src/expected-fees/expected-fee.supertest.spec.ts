import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ShipmentExpectedFeeResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseUser: string;
let otherOwner: string;
const shipments: Record<string, string> = {};
const accounts: Record<string, string> = {};
let cardId = '';

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Expected fee fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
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
  return { token, sid };
}

async function warehouse(merchant: string, code: string, city: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city,
      address_json: {},
    },
  });
  return row.id;
}

async function account(merchant: string, key: string) {
  const row = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  accounts[key] = row.id;
}

type Parcel = { province: string; declared: number; charged?: number; account: string };

async function shipment(merchant: string, key: string, wh: string | null, p: Parcel) {
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: p.province,
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accounts[p.account],
      tracking_code: `FEE${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: wh,
      declared_weight_g: p.declared,
      charged_weight_g: p.charged ?? null,
    },
  });
  shipments[key] = row.id;
}

const read = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/shipments/${id}/expected-fee`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const data = (res: request.Response) => (res.body as ShipmentExpectedFeeResponse).data;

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
    throw new Error('[FAIL_CLOSED] Expected-fee Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Expected fee shop' })),
  });
  const granted = await warehouse(shop, `WH-A-${shop.slice(0, 8)}`, 'Thành phố Hà Nội');
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`, 'Hà Nội');
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds both reconciliation permissions; this user is granted the first warehouse.
  scoped = (await session(shop, 'ACCOUNTANT', [granted])).token;
  // WAREHOUSE holds neither.
  warehouseUser = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await account(shop, 'rated');
  await account(shop, 'unrated');
  await account(other, 'foreign');
  const card = await db.rateCard.create({
    data: {
      merchant_id: shop,
      carrier_account_id: accounts.rated,
      version: 1,
      effective_from: new Date('2020-01-01T00:00:00Z'),
      checksum: 'f'.repeat(64),
      tiers: {
        create: [
          { route_type: 'INTRA_PROVINCE', weight_from_g: 0, weight_to_g: 3000, base_fee: 18_000n },
          {
            route_type: 'INTRA_PROVINCE',
            weight_from_g: 3000,
            weight_to_g: 50_000,
            base_fee: 18_000n,
            step_fee: 2_500n,
            step_weight_g: 500,
          },
          { route_type: 'INTER_PROVINCE', weight_from_g: 0, weight_to_g: 3000, base_fee: 30_000n },
        ],
      },
    },
  });
  cardId = card.id;
  await shipment(shop, 'inter', granted, { province: 'Đà Nẵng', declared: 1200, account: 'rated' });
  await shipment(shop, 'intra', granted, {
    province: 'hn',
    declared: 1200,
    charged: 3600,
    account: 'rated',
  });
  await shipment(shop, 'unrated', granted, {
    province: 'Hà Nội',
    declared: 1200,
    account: 'unrated',
  });
  await shipment(shop, 'hidden', hidden, { province: 'Hà Nội', declared: 1200, account: 'rated' });
  await shipment(other, 'foreign', null, {
    province: 'Hà Nội',
    declared: 1200,
    account: 'foreign',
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

test('AC-AUD-01-01 the owner reads the expected base freight with its tier and card', async () => {
  const res = await read(owner, shipments.inter);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ShipmentExpectedFeeResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.ok(Date.parse(body.meta.evaluated_at) > 0);
  assert.equal(body.data.status, 'CALCULATED');
  assert.equal(body.data.authoritative, false);
  assert.equal(body.data.route_type, 'INTER_PROVINCE');
  assert.equal(body.data.expected_total, 30_000);
  assert.equal(body.data.components[0].code, 'BASE_FREIGHT');
  assert.deepEqual(body.data.rate_card, {
    id: cardId,
    version: 1,
    effective_from: '2020-01-01',
    effective_to: null,
    volumetric_divisor: 5000,
  });
});

test('AC-AUD-01-02 AC-AUD-01-03 carrier weight and the same province pick the step tier', async () => {
  const view = data(await read(owner, shipments.intra));
  assert.equal(view.route_type, 'INTRA_PROVINCE');
  assert.deepEqual(view.weight, {
    basis: 'CARRIER_CHARGED',
    chargeable_g: 3600,
    carrier_charged_g: 3600,
    declared_g: 1200,
    volumetric_g: null,
  });
  const [base] = view.components;
  assert.ok('tier' in base, 'a rate card result prices a tier');
  assert.equal(base.tier.steps, 2);
  assert.equal(view.expected_total, 23_000);
});

test('AC-AUD-01-04 an account without a rate card is NO_RATE with no amount', async () => {
  const view = data(await read(owner, shipments.unrated));
  assert.equal(view.status, 'NO_RATE');
  assert.deepEqual(view.reasons, ['NO_RATE_CARD']);
  assert.equal(view.expected_total, null);
  assert.equal(view.rate_card, null);
});

test('AC-AUD-01-05 scope and tenant: out-of-scope, foreign and unknown ids are the same 404', async () => {
  assert.equal((await read(scoped, shipments.inter)).status, 200);
  denied(await read(scoped, shipments.hidden), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(otherOwner, shipments.inter), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, shipments.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  // The other shop has no rate card: its own shipment is readable and reports NO_RATE.
  assert.equal(data(await read(otherOwner, shipments.foreign)).status, 'NO_RATE');
  const audits = await db.auditLog.count({
    where: { merchant_id: shop, action: 'EXPECTED_FEE_READ_DENIED', entity_id: shipments.hidden },
  });
  assert.equal(audits, 1);
});

test('AC-AUD-01-06 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await read(null, shipments.inter), 401, 'UNAUTHENTICATED');
  denied(await read(warehouseUser, shipments.inter), 403, 'FORBIDDEN');
  const withBody = await read(owner, shipments.inter)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token, shipments.inter);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
