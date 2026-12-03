import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { ExpectedReturnListResponse } from '@shipde/contracts';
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
let ops: string;
let otherOwner: string;
const shipments: Record<string, string> = {};
let returningAt: Date;

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Returns fixture',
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

async function warehouse(merchant: string, code: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  return row.id;
}

/** Shipments are created in key order, one second apart, so the queue order is known. */
async function shipment(
  merchant: string,
  key: string,
  ref: string | null,
  status: ShipmentStatusEnum,
  index: number
) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0912345678',
      recipient_province: 'Fixture',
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
      carrier_account_id: account.id,
      tracking_code: `RET${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: ref,
      current_status: status,
      cod_amount: 250000n,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
    },
  });
  shipments[key] = row.id;
}

const list = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/returns/expected${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const ids = (res: request.Response) =>
  (res.body as ExpectedReturnListResponse).data.map((item) => item.shipment_id);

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
    throw new Error('[FAIL_CLOSED] Returns Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Returns shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:receive_return; this user is granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  // OPS_CSKH does not hold shipment:receive_return.
  ops = (await session(shop, 'OPS_CSKH')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await shipment(shop, 'returning', granted, 'RETURNING', 1);
  returningAt = new Date(Date.now() - 5 * 3600 * 1000);
  for (const [status, at] of [
    ['IN_TRANSIT', new Date(returningAt.getTime() - 3600 * 1000)],
    ['RETURNING', returningAt],
    ['RETURNING', new Date(returningAt.getTime() + 3600 * 1000)],
  ] as const)
    await db.shipmentEvent.create({
      data: {
        shipment_id: shipments.returning,
        raw_status: `raw-${status}-${at.getTime()}`,
        normalized_status: status,
        occurred_at: at,
        source: 'WEBHOOK',
        raw_payload: { recipient_phone: 'SECRET-MARKER' },
      },
    });
  // Stored by the warehouse code: the same granted row.
  await shipment(shop, 'returned', grantedCode, 'RETURNED', 2);
  await db.returnRecord.create({
    data: {
      merchant_id: shop,
      shipment_id: shipments.returned,
      tracking_code: 'fixture',
      expected_return_at: new Date('2027-01-05T00:00:00Z'),
    },
  });
  await shipment(shop, 'received', granted, 'RETURNED', 3);
  await db.returnRecord.create({
    data: {
      merchant_id: shop,
      shipment_id: shipments.received,
      tracking_code: 'fixture',
      received_at: new Date(),
    },
  });
  await shipment(shop, 'moving', granted, 'IN_TRANSIT', 4);
  await shipment(shop, 'elsewhere', hidden, 'RETURNING', 5);
  await shipment(shop, 'unplaced', null, 'RETURNING', 6);
  await shipment(other, 'foreign', null, 'RETURNING', 7);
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

test('AC-RET-01-01 the owner sees every unreceived return of the shop, oldest first', async () => {
  const res = await list(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ExpectedReturnListResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual(ids(res), [
    shipments.returning,
    shipments.returned,
    shipments.elsewhere,
    shipments.unplaced,
  ]);
  assert.deepEqual(body.meta, {
    correlation_id: body.meta.correlation_id,
    page: 1,
    page_size: 50,
    total: 4,
  });
  assert.doesNotMatch(res.text, /SECRET-MARKER|raw_payload|0912345678|cod_amount/);
});

test('AC-RET-01-02 a row carries the return start and the shop return record', async () => {
  const { data } = (await list(owner)).body as ExpectedReturnListResponse;
  const [returning, returned] = data;
  assert.equal(returning.current_status, 'RETURNING');
  assert.equal(returning.returning_since, returningAt.toISOString());
  assert.equal(returning.return_record_id, null);
  assert.equal(returned.current_status, 'RETURNED');
  assert.equal(returned.returning_since, null);
  assert.equal(returned.expected_return_at, '2027-01-05T00:00:00.000Z');
  assert.ok(returned.return_record_id);
});

test('AC-RET-01-03 scope and tenant: grants filter the queue; another shop sees only its own', async () => {
  assert.deepEqual(ids(await list(scoped)), [shipments.returning, shipments.returned]);
  assert.deepEqual(ids(await list(otherOwner)), [shipments.foreign]);
});

test('AC-RET-01-04 paging is stable and malformed or unknown keys are refused', async () => {
  const second = await list(owner, '?page=2&page_size=1');
  assert.deepEqual(ids(second), [shipments.returned]);
  assert.equal((second.body as ExpectedReturnListResponse).meta.total, 4);
  for (const query of ['?page=0', '?page_size=201', '?page=1&page=2', '?status=RETURNING']) {
    const res = await list(owner, query);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.doesNotMatch(res.text, /RETURNING/);
  }
  const unknown = await list(owner, '?status=RETURNING');
  assert.equal(unknown.body.error.fields[0].field, 'status');
});

test('AC-RET-01-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await list(null), 401, 'UNAUTHENTICATED');
  denied(await list(ops), 403, 'FORBIDDEN');
  denied(await list(ops, '?bogus=1'), 403, 'FORBIDDEN');
  const withBody = await list(owner).set('Content-Type', 'application/json').send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await list(ended.token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
