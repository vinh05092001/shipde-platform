import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RecipientTrackingLinkResponse, RecipientTrackingResponse } from '@shipde/contracts';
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

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Recipient link fixture',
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
      recipient_name: 'PII-NAME-MARKER',
      recipient_phone: '0909000111',
      recipient_province: 'Fixture',
      recipient_address: 'PII-ADDRESS-MARKER',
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
      cod_amount: 250000n,
    },
  });
  shipments[key] = row.id;
  await db.shipmentEvent.create({
    data: {
      shipment_id: row.id,
      raw_status: 'RAW-TEXT-MARKER',
      normalized_status: 'IN_TRANSIT',
      occurred_at: new Date(Date.now() - 2 * HOUR),
      received_at: new Date(Date.now() - 2 * HOUR),
      source: 'WEBHOOK',
      raw_payload: { recipient_phone: 'SECRET-MARKER' },
    },
  });
}

const issue = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/shipments/${id}/recipient-links`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const view = (token: string) =>
  request(app.getHttpServer())
    .get(`/api/v1/recipient-tracking/${token}`)
    .set('x-correlation-id', randomUUID());
const linkOf = (res: request.Response) => (res.body as RecipientTrackingLinkResponse).data;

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
    throw new Error('[FAIL_CLOSED] Recipient link Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): path and body guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Recipient link shop' })),
  });
  const granted = await warehouse(shop, `WH-A-${shop.slice(0, 8)}`);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:track_exceptions; this user is granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  // ACCOUNTANT does not hold shipment:track_exceptions.
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await shipment(shop, 'granted', granted);
  await shipment(shop, 'elsewhere', hidden);
  await shipment(other, 'foreign', null);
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

test('AC-RECIP-01-01 a granted user issues a link; only the token hash is stored', async () => {
  const res = await issue(scoped, shipments.granted);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const link = linkOf(res);
  assert.match(link.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(link.shipment_id, shipments.granted);
  const days = (Date.parse(link.expires_at) - Date.now()) / (24 * HOUR);
  assert.ok(days > 13.9 && days <= 14);
  const row = await db.recipientTrackingLink.findFirst({
    where: { id: link.link_id, merchant_id: shop },
  });
  assert.equal(row?.token_hash, createHash('sha256').update(link.token).digest('hex'));
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'RECIPIENT_LINK_CREATED', entity_id: shipments.granted },
  });
  assert.equal(audits.length, 1);
  assert.doesNotMatch(JSON.stringify(audits), new RegExp(link.token));
});

test('AC-RECIP-01-02 the link holder sees only the minimum, with no session', async () => {
  const link = linkOf(await issue(owner, shipments.granted));
  const res = await view(link.token);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['x-robots-tag'], 'noindex');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as RecipientTrackingResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(body.data.current_status, 'IN_TRANSIT');
  assert.equal(body.data.freshness, 'FRESH');
  assert.deepEqual(Object.keys(body.data.events[0]).sort(), ['occurred_at', 'status']);
  assert.match(body.data.tracking_code_masked, /^\*+[0-9A-F]{4}$/);
  assert.doesNotMatch(
    res.text,
    new RegExp(
      `MARKER|0909000111|250000|${shipments.granted}|${shop}|tracking_code"|shipment_id|order`,
      'i'
    )
  );
});

test('AC-RECIP-01-03 out-of-scope, foreign, unknown and malformed shipment ids: audited 404', async () => {
  denied(await issue(scoped, shipments.elsewhere), 404, 'RESOURCE_NOT_FOUND');
  denied(await issue(otherOwner, shipments.granted), 404, 'RESOURCE_NOT_FOUND');
  denied(await issue(owner, shipments.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await issue(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  const malformed = await issue(owner, '%FF');
  denied(malformed, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(malformed.text, /%FF|\\xff/i);
  assert.equal(
    await db.auditLog.count({
      where: { merchant_id: shop, action: 'RECIPIENT_LINK_DENIED', entity_id: shipments.elsewhere },
    }),
    1
  );
  assert.equal(
    await db.recipientTrackingLink.count({ where: { shipment_id: shipments.foreign } }),
    0
  );
  assert.equal(linkOf(await issue(otherOwner, shipments.foreign)).shipment_id, shipments.foreign);
});

test('AC-RECIP-01-03 malformed, unknown, expired and revoked tokens are the same 404', async () => {
  const expired = linkOf(await issue(owner, shipments.granted));
  const revoked = linkOf(await issue(owner, shipments.granted));
  await db.recipientTrackingLink.updateMany({
    where: { id: expired.link_id, merchant_id: shop },
    data: {
      created_at: new Date(Date.now() - 30 * 24 * HOUR),
      expires_at: new Date(Date.now() - HOUR),
    },
  });
  await db.recipientTrackingLink.updateMany({
    where: { id: revoked.link_id, merchant_id: shop },
    data: { revoked_at: new Date() },
  });
  denied(await view(expired.token), 404, 'RESOURCE_NOT_FOUND');
  denied(await view(revoked.token), 404, 'RESOURCE_NOT_FOUND');
  denied(await view('A'.repeat(43)), 404, 'RESOURCE_NOT_FOUND');
  denied(await view('not-a-token'), 404, 'RESOURCE_NOT_FOUND');
  const undecodable = await view('%FF');
  denied(undecodable, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(undecodable.text, /%FF|\\xff/i);
});

test('AC-RECIP-01-04 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await issue(null, shipments.granted), 401, 'UNAUTHENTICATED');
  denied(await issue(accountant, shipments.granted), 403, 'FORBIDDEN');
  const withBody = await issue(owner, shipments.granted)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const link = linkOf(await issue(owner, shipments.granted));
  const readBody = await view(link.token).set('Content-Type', 'application/json').send('{}');
  denied(readBody, 400, 'VALIDATION_ERROR');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await issue(ended.token, shipments.granted);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
