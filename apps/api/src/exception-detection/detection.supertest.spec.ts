import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { ExceptionDetectionResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HOUR = 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
let [owner, scoped, accountant, otherOwner, hidden, grantedRef] = ['', '', '', '', '', ''];
const shipments: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Detection fixture',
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
async function event(key: string, status: ShipmentStatusEnum, ago: number, seen = ago) {
  await db.shipmentEvent.create({
    data: {
      shipment_id: shipments[key],
      raw_status: `raw-${status}`,
      normalized_status: status,
      occurred_at: new Date(Date.now() - ago * HOUR),
      received_at: new Date(Date.now() - seen * HOUR),
      source: 'WEBHOOK',
    },
  });
}

const detect = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/shipments/${id}/exception-detection`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const data = (res: request.Response) => (res.body as ExceptionDetectionResponse).data;
const cases = (key: string) => db.exceptionCase.count({ where: { shipment_id: shipments[key] } });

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
    throw new Error(
      '[FAIL_CLOSED] Exception detection Supertests require a PostgreSQL DATABASE_URL.'
    );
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Detection shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = (grantedRef = await warehouse(shop, grantedCode));
  hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:track_exceptions (granted the first warehouse only); ACCOUNTANT not.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await shipment(shop, 'slow', grantedCode);
  await event('slow', 'PICKING', 26);
  await shipment(shop, 'stuck', granted);
  await event('stuck', 'IN_TRANSIT', 50);
  await shipment(shop, 'fresh', granted);
  await event('fresh', 'PICKING', 2);
  // An old PICKING scan arrived last, but the parcel has moved since: the newer event decides.
  await shipment(shop, 'moved', granted);
  await event('moved', 'IN_TRANSIT', 1);
  await event('moved', 'PICKING', 30, 0);
  await shipment(shop, 'silent', granted);
  await shipment(shop, 'race', granted);
  await event('race', 'PICKING', 25);
  await shipment(shop, 'elsewhere', hidden);
  await event('elsewhere', 'PICKING', 30);
  await shipment(other, 'foreign', null);
  await event('foreign', 'PICKING', 30);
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

test('AC-EXC-01-01 a slow pickup opens one PICKUP_DELAY case, due from the carrier time', async () => {
  const res = await detect(owner, shipments.slow);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ExceptionDetectionResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(body.data.opened, true);
  assert.equal(body.data.basis_status, 'PICKING');
  const occurred = Date.parse(body.data.basis_occurred_at ?? '');
  assert.equal(body.data.case?.exception_type, 'PICKUP_DELAY');
  assert.equal(body.data.case?.status, 'OPEN');
  assert.equal(Date.parse(body.data.case?.deadline_at ?? ''), occurred + 30 * HOUR);
  const row = await db.exceptionCase.findFirstOrThrow({ where: { shipment_id: shipments.slow } });
  assert.equal(row.merchant_id, shop);
  assert.equal(row.warehouse_id, `WH-A-${shop.slice(0, 8)}`);
  assert.equal(row.id, body.data.case?.id);
  const audits = await db.auditLog.count({
    where: { merchant_id: shop, action: 'EXCEPTION_CASE_OPENED', entity_id: row.id },
  });
  assert.equal(audits, 1);
});

test('AC-EXC-01-02 a stuck parcel opens STUCK_IN_TRANSIT; a repeat run keeps the one case', async () => {
  const first = data(await detect(scoped, shipments.stuck));
  assert.equal(first.opened, true);
  assert.equal(first.case?.exception_type, 'STUCK_IN_TRANSIT');
  assert.equal(
    Date.parse(first.case?.deadline_at ?? ''),
    Date.parse(first.basis_occurred_at ?? '') + 96 * HOUR
  );
  const again = data(await detect(owner, shipments.stuck));
  assert.equal(again.opened, false);
  assert.deepEqual(again.case, first.case);
  assert.equal(await cases('stuck'), 1);
});

test('AC-EXC-01-02 concurrent runs open exactly one case', async () => {
  const [a, b] = await Promise.all([detect(owner, shipments.race), detect(owner, shipments.race)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual([data(a).opened, data(b).opened].sort(), [false, true]);
  assert.equal(data(a).case?.id, data(b).case?.id);
  assert.equal(await cases('race'), 1);
});

test('AC-EXC-01-03 fresh, moved-on and silent shipments open nothing', async () => {
  const fresh = data(await detect(owner, shipments.fresh));
  assert.deepEqual({ case: fresh.case, opened: fresh.opened }, { case: null, opened: false });
  const moved = data(await detect(owner, shipments.moved));
  assert.equal(moved.basis_status, 'IN_TRANSIT');
  assert.equal(moved.case, null);
  const silent = data(await detect(owner, shipments.silent));
  assert.deepEqual(
    [silent.basis_status, silent.basis_occurred_at, silent.case],
    [null, null, null]
  );
  assert.equal((await cases('fresh')) + (await cases('moved')) + (await cases('silent')), 0);
});

test('AC-EXC-01-04 out-of-scope, foreign, unknown and undecodable ids are the same 404', async () => {
  denied(await detect(scoped, shipments.elsewhere), 404, 'RESOURCE_NOT_FOUND');
  denied(await detect(otherOwner, shipments.slow), 404, 'RESOURCE_NOT_FOUND');
  denied(await detect(owner, shipments.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await detect(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  const res = await detect(owner, '%FF');
  denied(res, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(res.text, /%FF|\\xff/i);
  const denial = { action: 'EXCEPTION_DETECTION_DENIED', entity_id: shipments.elsewhere };
  assert.equal(await db.auditLog.count({ where: { merchant_id: shop, ...denial } }), 1);
  // Round 1: a granted shipment's existing case stored under another warehouse stays hidden.
  await shipment(shop, 'split', grantedRef);
  await event('split', 'IN_TRANSIT', 50);
  const split = { merchant_id: shop, shipment_id: shipments.split, tracking_code: 'SPLIT' };
  const kept = { ...split, warehouse_id: hidden, deadline_at: new Date() };
  await db.exceptionCase.create({ data: { ...kept, exception_type: 'STUCK_IN_TRANSIT' } });
  denied(await detect(scoped, shipments.split), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(data(await detect(owner, shipments.split)).case?.status, 'OPEN');
  assert.equal(data(await detect(otherOwner, shipments.foreign)).opened, true);
  const opened = await db.exceptionCase.findFirst({ where: { shipment_id: shipments.foreign } });
  assert.equal(opened?.merchant_id, other);
});

test('AC-EXC-01-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await detect(null, shipments.elsewhere), 401, 'UNAUTHENTICATED');
  denied(await detect(null, '%FF'), 401, 'UNAUTHENTICATED');
  denied(await detect(accountant, shipments.elsewhere), 403, 'FORBIDDEN');
  const withBody = await detect(owner, shipments.elsewhere)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await detect(ended.token, shipments.elsewhere);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
  assert.equal(await cases('elsewhere'), 0);
});
