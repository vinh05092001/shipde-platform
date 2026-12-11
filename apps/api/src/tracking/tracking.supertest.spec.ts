import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { ShipmentTrackingResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HOUR = 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let accountant: string;
let otherOwner: string;
const shipments: Record<string, string> = {};
const events: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Tracking fixture',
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

async function shipment(merchant: string, key: string, ref: string | null) {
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
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code: `TRK${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: ref,
      current_status: 'PICKING',
    },
  });
  shipments[key] = row.id;
}

/** An event that occurred and was received the given number of hours ago. */
async function event(
  key: string,
  status: ShipmentStatusEnum,
  occurredH: number,
  receivedH: number
) {
  const row = await db.shipmentEvent.create({
    data: {
      shipment_id: shipments[key],
      raw_status: `raw-${status}`,
      normalized_status: status,
      occurred_at: new Date(Date.now() - occurredH * HOUR),
      received_at: new Date(Date.now() - receivedH * HOUR),
      source: 'WEBHOOK',
      raw_payload: { recipient_phone: 'SECRET-MARKER' },
    },
  });
  events[`${key}:${status}`] = row.id;
}

const read = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/shipments/${id}/tracking`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const data = (res: request.Response) => (res.body as ShipmentTrackingResponse).data;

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
    throw new Error('[FAIL_CLOSED] Tracking Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Tracking shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:track_exceptions; this user is granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  // ACCOUNTANT does not hold shipment:track_exceptions.
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await shipment(shop, 'moving', grantedCode);
  // The PICKING scan occurred first but arrived last: it must not become the current state.
  await event('moving', 'IN_TRANSIT', 2, 2);
  await event('moving', 'PICKING', 3, 1);
  await shipment(shop, 'quiet', granted);
  await event('quiet', 'IN_TRANSIT', 30, 30);
  await shipment(shop, 'delivered', granted);
  await event('delivered', 'DELIVERED', 40, 40);
  await shipment(shop, 'elsewhere', hidden);
  await shipment(other, 'foreign', null);
  await event('foreign', 'IN_TRANSIT', 1, 1);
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

test('AC-TRK-04-01 the owner reads the timeline newest first, without raw payloads', async () => {
  const res = await read(owner, shipments.moving);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.doesNotMatch(res.text, /SECRET-MARKER|raw_payload/);
  const body = res.body as ShipmentTrackingResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.ok(Date.parse(body.meta.evaluated_at) > 0);
  assert.deepEqual(
    body.data.events.map((e) => e.id),
    [events['moving:IN_TRANSIT'], events['moving:PICKING']]
  );
  assert.equal(body.data.events[0].raw_status, 'raw-IN_TRANSIT');
  assert.equal(body.data.events_total, 2);
  assert.equal(body.data.events_truncated, false);
  assert.equal(body.data.carrier_code, 'GHN');
});

test('AC-TRK-04-02 the current state is the event that occurred last', async () => {
  const view = data(await read(owner, shipments.moving));
  assert.equal(view.current_status, 'IN_TRANSIT');
  assert.equal(view.current_status_source, 'EVENT');
  assert.equal(view.recorded_status, 'PICKING');
  const none = data(await read(owner, shipments.elsewhere));
  assert.equal(none.current_status, 'PICKING');
  assert.equal(none.current_status_source, 'SHIPMENT_RECORD');
  assert.equal(none.current_status_at, null);
  assert.deepEqual(none.events, []);
});

test('AC-TRK-04-03 freshness is FRESH, STALE, FINAL or NO_EVENTS', async () => {
  assert.equal(data(await read(owner, shipments.moving)).freshness.state, 'FRESH');
  assert.equal(data(await read(owner, shipments.quiet)).freshness.state, 'STALE');
  assert.equal(data(await read(owner, shipments.delivered)).freshness.state, 'FINAL');
  const none = data(await read(owner, shipments.elsewhere)).freshness;
  assert.deepEqual(none, { state: 'NO_EVENTS', last_received_at: null, stale_after_hours: 24 });
});

test('AC-TRK-04-04 scope and tenant: out-of-scope, foreign and unknown ids are the same 404', async () => {
  assert.equal((await read(scoped, shipments.moving)).status, 200);
  assert.equal((await read(scoped, shipments.quiet)).status, 200);
  denied(await read(scoped, shipments.elsewhere), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(otherOwner, shipments.moving), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, shipments.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await read(otherOwner, shipments.foreign)).status, 200);
  const audits = await db.auditLog.count({
    where: { merchant_id: shop, action: 'TRACKING_READ_DENIED', entity_id: shipments.elsewhere },
  });
  assert.equal(audits, 1);
});

test('AC-TRK-04-04 an undecodable id is the same audited 404 and echoes nothing', async () => {
  const malformed = { merchant_id: shop, action: 'TRACKING_READ_DENIED', entity_id: 'invalid-id' };
  const before = await db.auditLog.count({ where: malformed });
  const res = await read(owner, '%FF');
  denied(res, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(res.text, /%FF|\\xff/i);
  assert.equal(await db.auditLog.count({ where: malformed }), before + 1);
  denied(await read(null, '%FF'), 401, 'UNAUTHENTICATED');
});

test('AC-TRK-04-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await read(null, shipments.moving), 401, 'UNAUTHENTICATED');
  denied(await read(accountant, shipments.moving), 403, 'FORBIDDEN');
  const withBody = await read(owner, shipments.moving)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token, shipments.moving);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});

test('tracking exposes the precise latest failure and keeps the recorded projection separate', async () => {
  await shipment(shop, 'failedDelivery', null);
  const shipment_id = shipments.failedDelivery;
  await db.shipment.update({ where: { id: shipment_id }, data: { current_status: 'IN_TRANSIT' } });
  const { applyCarrierScans } = await import('../tracking-poll/apply-scans');
  const target = { id: shipment_id, merchant_id: shop, carrier_code: 'GHN' as const };
  await db.$transaction((tx) =>
    applyCarrierScans(
      tx,
      target,
      [{ raw_status: 'delivery_fail', occurred_at: new Date(Date.now() - 60000) }],
      'POLLING'
    )
  );
  const response = await read(owner, shipment_id).expect(200);
  assert.equal(data(response).current_status, 'DELIVERY_FAILED');
  assert.equal(data(response).recorded_status, 'IN_TRANSIT');
  assert.equal(data(response).current_status_source, 'EVENT');
  const queue = await request(app.getHttpServer())
    .get('/api/v1/exceptions')
    .set('Authorization', `Bearer ${owner}`)
    .expect(200);
  assert.ok(
    queue.body.data.some(
      (item: { shipment_id: string; exception_type: string }) =>
        item.shipment_id === shipment_id && item.exception_type === 'DELIVERY_FAIL'
    )
  );
  const foreignQueue = await request(app.getHttpServer())
    .get('/api/v1/exceptions')
    .set('Authorization', `Bearer ${otherOwner}`)
    .expect(200);
  assert.equal(
    foreignQueue.body.data.some(
      (item: { shipment_id: string }) => item.shipment_id === shipment_id
    ),
    false
  );

  await db.$transaction((tx) =>
    applyCarrierScans(
      tx,
      target,
      [{ raw_status: 'delivering', occurred_at: new Date(Date.now() - 1000) }],
      'POLLING'
    )
  );
  assert.equal(data(await read(owner, shipment_id).expect(200)).current_status, 'OUT_FOR_DELIVERY');
});
