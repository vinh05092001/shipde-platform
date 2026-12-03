import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  ShipmentTrackingEventPageResponse,
  ShipmentTrackingResponse,
} from '@shipde/contracts';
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
let accountant: string;
let otherOwner: string;
const ids: Record<string, string> = {};
const codes: Record<string, string> = {};
let foreignEvent: string;

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Tracking A2 fixture',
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
  return token;
}

async function shipment(merchant: string, key: string, warehouse_id: string | null) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  codes[key] = `GHNA2${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code: codes[key],
      warehouse_id,
      current_status: 'PICKING',
    },
  });
  ids[key] = row.id;
}

/** received_at is left to the database clock, so ties carry microseconds a JS Date cannot hold. */
async function event(key: string, raw: string, occurred_at: Date) {
  const row = await db.shipmentEvent.create({
    data: {
      shipment_id: ids[key],
      raw_status: raw,
      normalized_status: 'IN_TRANSIT',
      occurred_at,
      source: 'POLLING',
      raw_payload: { recipient_phone: 'SECRET-MARKER' },
    },
  });
  return row.id;
}

const get = (token: string | null, path: string) => {
  const req = request(app.getHttpServer()).get(path).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const byWaybill = (token: string | null, code: string, query = '') =>
  get(token, `/api/v1/tracking/waybills/${code}${query}`);
const page = (token: string | null, id: string, query = '') =>
  get(token, `/api/v1/shipments/${id}/tracking/events${query}`);

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const waybillDenials = () =>
  db.auditLog.count({
    where: { merchant_id: shop, action: 'TRACKING_READ_DENIED', entity_id: 'waybill' },
  });

before(async () => {
  // CI copies .env.example and does not export DATABASE_URL; that database is the runner's own.
  const url =
    previousUrl?.trim() ||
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
    throw new Error('[FAIL_CLOSED] Tracking A2 Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Tracking A2 shop' })),
  });
  const warehouse = (code: string) =>
    db.warehouse.create({
      data: {
        merchant_id: shop,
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
  const granted = (await warehouse(`WH-A2A-${shop.slice(0, 8)}`)).id;
  const hidden = (await warehouse(`WH-A2B-${shop.slice(0, 8)}`)).id;
  owner = await session(shop, 'OWNER');
  scoped = await session(shop, 'WAREHOUSE', [granted]);
  accountant = await session(shop, 'ACCOUNTANT');
  otherOwner = await session(other, 'OWNER');
  await shipment(shop, 'moving', granted);
  const tie = new Date(Date.now() - 3600 * 1000);
  await event('moving', 'picked', new Date(Date.now() - 3 * 3600 * 1000));
  await event('moving', 'hub-a', tie);
  await event('moving', 'hub-b', tie);
  await event('moving', 'out', new Date(Date.now() - 600 * 1000));
  await shipment(shop, 'elsewhere', hidden);
  await shipment(other, 'foreign', null);
  foreignEvent = await event('foreign', 'foreign', new Date());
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

test('AC-TRK-04-06 a typed waybill finds the shop shipment timeline, with an optional carrier', async () => {
  const typed = codes.moving.toLowerCase().replace(/^(.{4})/, '$1%20');
  const res = await byWaybill(owner, typed, '?carrier=ghn');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.doesNotMatch(res.text, /SECRET-MARKER|raw_payload/);
  const body = res.body as ShipmentTrackingResponse;
  assert.equal(body.data.shipment_id, ids.moving);
  assert.equal(body.data.events_total, 4);
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal((await byWaybill(scoped, codes.moving)).status, 200);
});

test('AC-TRK-04-07 other carrier, scope, tenant, unknown and malformed codes are one audited 404', async () => {
  const start = await waybillDenials();
  denied(await byWaybill(owner, codes.moving, '?carrier=VTP'), 404, 'RESOURCE_NOT_FOUND');
  denied(await byWaybill(scoped, codes.elsewhere), 404, 'RESOURCE_NOT_FOUND');
  denied(await byWaybill(owner, codes.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await byWaybill(owner, 'GHNA2UNKNOWN'), 404, 'RESOURCE_NOT_FOUND');
  const malformed = await byWaybill(owner, '%FF');
  denied(malformed, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(malformed.text, /%FF|\\xff/i);
  assert.equal(await waybillDenials(), start + 4);
  const rows = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'TRACKING_READ_DENIED', entity_id: 'waybill' },
  });
  assert.doesNotMatch(JSON.stringify(rows), new RegExp(codes.elsewhere));
  assert.equal((await byWaybill(otherOwner, codes.foreign)).status, 200);
});

test('AC-TRK-04-07 session, permission, carrier and body are checked in that order', async () => {
  denied(await byWaybill(null, codes.moving), 401, 'UNAUTHENTICATED');
  denied(await byWaybill(accountant, codes.moving, '?carrier=XYZ'), 403, 'FORBIDDEN');
  const unknown = await byWaybill(owner, codes.moving, '?carrier=XYZ');
  denied(unknown, 400, 'VALIDATION_ERROR');
  assert.equal(unknown.body.error.fields[0].field, 'carrier');
  denied(await byWaybill(owner, codes.moving, '?carrier=GHN&carrier=GHN'), 400, 'VALIDATION_ERROR');
  denied(
    await byWaybill(owner, codes.moving).set('Content-Type', 'application/json').send('{"x":'),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await page(owner, ids.moving).set('Content-Type', 'application/json').send('{}'),
    400,
    'VALIDATION_ERROR'
  );
});

test('AC-TRK-04-08 paging walks every event once in timeline order, ties included', async () => {
  const timeline = (
    (await get(owner, `/api/v1/shipments/${ids.moving}/tracking`)).body as ShipmentTrackingResponse
  ).data.events.map((e) => e.id);
  assert.equal(timeline.length, 4);
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 5; i++) {
    const res = await page(owner, ids.moving, `?limit=1${cursor ? `&before=${cursor}` : ''}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.doesNotMatch(res.text, /SECRET-MARKER|raw_payload/);
    const body = res.body as ShipmentTrackingEventPageResponse;
    assert.equal(body.meta.page_size, 1);
    seen.push(...body.data.events.map((e) => e.id));
    cursor = body.data.next_cursor;
    if (!cursor) break;
  }
  assert.deepEqual(seen, timeline);
  const rest = (await page(owner, ids.moving, `?before=${timeline[0]}`))
    .body as ShipmentTrackingEventPageResponse;
  assert.deepEqual(
    rest.data.events.map((e) => e.id),
    timeline.slice(1)
  );
  assert.equal(rest.data.next_cursor, null);
  assert.equal(rest.meta.page_size, 50);
});

test('AC-TRK-04-08 foreign cursors and bad limits are 400; hidden shipments are 404', async () => {
  const foreign = await page(owner, ids.moving, `?before=${foreignEvent}`);
  denied(foreign, 400, 'VALIDATION_ERROR');
  assert.equal(foreign.body.error.fields[0].field, 'before');
  denied(await page(owner, ids.moving, '?limit=201'), 400, 'VALIDATION_ERROR');
  denied(await page(accountant, ids.moving, '?limit=0'), 403, 'FORBIDDEN');
  denied(await page(scoped, ids.elsewhere), 404, 'RESOURCE_NOT_FOUND');
  denied(await page(otherOwner, ids.moving), 404, 'RESOURCE_NOT_FOUND');
  denied(await page(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await page(scoped, ids.moving)).status, 200);
});
