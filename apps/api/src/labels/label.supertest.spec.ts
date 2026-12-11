import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { ShipmentLabelResponse } from '@shipde/contracts';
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

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Label fixture',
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
      name: `Kho ${code}`,
      contact_name: 'Thủ kho',
      contact_phone: '0987654321',
      address_line: '1 Phố Huế',
      district: 'Hai Bà Trưng',
      city: 'Hà Nội',
      address_json: {},
    },
  });
  return row.id;
}

async function shipment(
  merchant: string,
  key: string,
  ref: string | null,
  current_status: ShipmentStatusEnum = 'PICKING',
  trackingCode = `LBL${randomUUID().replaceAll('-', '').toUpperCase()}`
) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Nguyễn Văn A',
      recipient_phone: '0912345678',
      recipient_province: 'Hồ Chí Minh',
      recipient_district: 'Quận 1',
      recipient_address: '12 Lê Lợi',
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
      tracking_code: trackingCode,
      warehouse_id: ref,
      current_status,
      cod_amount: 250000n,
      declared_weight_g: 500,
    },
  });
  shipments[key] = row.id;
}

const read = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/shipments/${id}/label`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const label = (res: request.Response) => (res.body as ShipmentLabelResponse).data;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.doesNotMatch(res.text, /0912345678|Lê Lợi/);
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
    throw new Error('[FAIL_CLOSED] Label Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Label shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  // OWNER holds every permission, pii:unmask included.
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:print_handover but not pii:unmask; granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  // OPS_CSKH does not hold shipment:print_handover.
  ops = (await session(shop, 'OPS_CSKH')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await shipment(shop, 'ready', grantedCode);
  await shipment(shop, 'awaitingPickup', granted, 'DRAFT');
  await shipment(shop, 'unissued', granted, 'DRAFT', '');
  await shipment(shop, 'cancelled', granted, 'CANCELLED');
  // Stored PICKING, but the latest carrier event cancelled it: /tracking reports CANCELLED.
  await shipment(shop, 'eventcancelled', granted);
  await db.shipmentEvent.create({
    data: {
      shipment_id: shipments.eventcancelled,
      raw_status: 'raw-CANCELLED',
      normalized_status: 'CANCELLED',
      occurred_at: new Date(),
      source: 'WEBHOOK',
    },
  });
  await shipment(shop, 'elsewhere', hidden);
  await shipment(shop, 'nosender', null);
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

test('AC-LBL-01-01 the owner gets the normalized label with the full phone, no ETag', async () => {
  const res = await read(owner, shipments.ready);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ShipmentLabelResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.ok(Date.parse(body.meta.generated_at) > 0);
  assert.equal(body.data.source, 'SHIPDE_NORMALIZED');
  assert.deepEqual(body.data.barcode, { symbology: 'CODE128', value: body.data.tracking_code });
  assert.equal(body.data.sender.name, `Kho WH-A-${shop.slice(0, 8)}`);
  assert.equal(body.data.recipient.phone, '0912345678');
  assert.equal(body.data.recipient.address_line, '12 Lê Lợi');
  assert.equal(body.data.cod_amount, 250000);
});

test('AC-LBL-01-01 warehouse staff without pii:unmask get a masked phone', async () => {
  const data = label(await read(scoped, shipments.ready));
  assert.equal(data.recipient.phone, '091****678');
  assert.equal(data.recipient.phone_masked, true);
});

test('AC-LBL-01-02 an issued DRAFT waybill has a label before pickup; no waybill or cancellation refuses', async () => {
  const issued = await read(owner, shipments.awaitingPickup);
  assert.equal(issued.status, 200);
  assert.equal(label(issued).status, 'DRAFT');
  assert.equal(label(issued).barcode.value, label(issued).tracking_code);
  const unissued = await read(owner, shipments.unissued);
  denied(unissued, 409, 'LABEL_NOT_AVAILABLE');
  assert.equal(unissued.body.error.fields[0].code, 'NOT_CREATED');
  const cancelled = await read(owner, shipments.cancelled);
  denied(cancelled, 409, 'LABEL_NOT_AVAILABLE');
  assert.equal(cancelled.body.error.fields[0].code, 'CANCELLED');
  const byEvent = await read(owner, shipments.eventcancelled);
  denied(byEvent, 409, 'LABEL_NOT_AVAILABLE');
  assert.equal(byEvent.body.error.fields[0].code, 'CANCELLED');
});

test('AC-LBL-01-03 a shipment without a pickup warehouse names no sender: 409', async () => {
  const res = await read(owner, shipments.nosender);
  denied(res, 409, 'LABEL_NOT_AVAILABLE');
  assert.equal(res.body.error.fields[0].field, 'warehouse_id');
  assert.equal(res.body.error.fields[0].code, 'MISSING_SENDER');
});

test('AC-LBL-01-04 out-of-scope, foreign, unknown and malformed ids are one audited 404', async () => {
  denied(await read(scoped, shipments.elsewhere), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(otherOwner, shipments.ready), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, shipments.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  const audits = await db.auditLog.count({
    where: { merchant_id: shop, action: 'LABEL_READ_DENIED', entity_id: shipments.elsewhere },
  });
  assert.equal(audits, 1);
  const malformed = await db.auditLog.count({
    where: { merchant_id: shop, action: 'LABEL_READ_DENIED', entity_id: 'invalid-id' },
  });
  assert.equal(malformed, 1);
});

test('AC-LBL-01-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await read(null, shipments.ready), 401, 'UNAUTHENTICATED');
  denied(await read(null, '%FF'), 401, 'UNAUTHENTICATED');
  denied(await read(ops, shipments.ready), 403, 'FORBIDDEN');
  const withBody = await read(owner, shipments.ready)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token, shipments.ready);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
