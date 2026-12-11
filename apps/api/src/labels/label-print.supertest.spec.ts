import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { ShipmentLabelPrintResponse } from '@shipde/contracts';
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
      full_name: 'Label print fixture',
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
      printer_paper_size: 'A5',
      printer_dpi: 300,
      printer_name: 'Xprinter',
    },
  });
  return row.id;
}

async function shipment(
  merchant: string,
  key: string,
  ref: string | null,
  current_status: ShipmentStatusEnum = 'PICKING'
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
      tracking_code: `LBP${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: ref,
      current_status,
      cod_amount: 250000n,
      declared_weight_g: 500,
    },
  });
  shipments[key] = row.id;
}

const print = (token: string | null, body: unknown) => {
  const req = request(app.getHttpServer())
    .post('/api/v1/shipments/labels/print')
    .set('x-correlation-id', randomUUID());
  const authed = token === null ? req : req.set('Authorization', `Bearer ${token}`);
  return typeof body === 'string'
    ? authed.set('Content-Type', 'application/json').send(body)
    : authed.send(body as object);
};
const items = (res: request.Response) => (res.body as ShipmentLabelPrintResponse).data.items;
const recorded = (shipment_id: string) =>
  db.shipmentLabelPrint.count({ where: { merchant_id: shop, shipment_id } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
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
    throw new Error('[FAIL_CLOSED] Label print Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Label print shop' })),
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
  await shipment(shop, 'ready', grantedCode, 'DRAFT');
  await shipment(shop, 'second', granted);
  await shipment(shop, 'cancelled', granted, 'CANCELLED');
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

test('AC-LBL-02-01 a first print is number 1 with warehouse defaults; the next is a reprint', async () => {
  const first = await print(owner, { shipment_ids: [shipments.ready] });
  assert.equal(first.status, 200);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.equal(first.headers.etag, undefined);
  const body = first.body as ShipmentLabelPrintResponse;
  assert.equal(body.meta.correlation_id, first.headers['x-correlation-id']);
  assert.ok(Date.parse(body.meta.printed_at) > 0);
  const [item] = body.data.items;
  assert.deepEqual(
    [item.print_number, item.reprint, item.paper_size, item.paper_size_source, item.dpi],
    [1, false, 'A5', 'WAREHOUSE', 300]
  );
  assert.equal(item.printer_name, 'Xprinter');
  assert.equal(item.label.source, 'SHIPDE_NORMALIZED');
  assert.equal(item.label.status, 'DRAFT');
  assert.equal(item.label.barcode.value, item.label.tracking_code);
  const again = items(await print(scoped, { shipment_ids: [shipments.ready.toUpperCase()] }));
  assert.deepEqual([again[0].print_number, again[0].reprint], [2, true]);
  assert.equal(again[0].label.recipient.phone, '091****678');
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: shipments.ready, action: { startsWith: 'LABEL_' } },
    orderBy: { created_at: 'asc' },
  });
  assert.deepEqual(
    audits.map((a) => a.action),
    ['LABEL_PRINTED', 'LABEL_REPRINTED']
  );
  assert.doesNotMatch(JSON.stringify(audits), /0912345678|Lê Lợi|Xprinter/);
});

test('AC-LBL-02-02 a bulk print keeps request order and applies the requested paper size', async () => {
  const ids = [shipments.second, shipments.ready];
  const res = await print(owner, { shipment_ids: ids, paper_size: 'K80' });
  assert.equal(res.status, 200);
  assert.deepEqual(
    items(res).map((i) => [i.shipment_id, i.paper_size, i.paper_size_source]),
    [
      [shipments.second, 'K80', 'REQUEST'],
      [shipments.ready, 'K80', 'REQUEST'],
    ]
  );
  assert.equal(await recorded(shipments.second), 1);
  assert.equal(await recorded(shipments.ready), 3);
});

test('AC-LBL-02-03 one unprintable shipment refuses the whole request and records nothing', async () => {
  const before = await recorded(shipments.second);
  const hidden = await print(scoped, { shipment_ids: [shipments.second, shipments.elsewhere] });
  denied(hidden, 404, 'RESOURCE_NOT_FOUND');
  assert.equal(hidden.body.error.fields[0].field, 'shipment_ids[1]');
  denied(await print(otherOwner, { shipment_ids: [shipments.ready] }), 404, 'RESOURCE_NOT_FOUND');
  denied(await print(owner, { shipment_ids: [shipments.foreign] }), 404, 'RESOURCE_NOT_FOUND');
  const cancelled = await print(owner, { shipment_ids: [shipments.second, shipments.cancelled] });
  denied(cancelled, 409, 'LABEL_NOT_AVAILABLE');
  assert.equal(cancelled.body.error.fields[0].field, 'shipment_ids[1].status');
  assert.equal(await recorded(shipments.second), before);
  const audits = await db.auditLog.count({
    where: { merchant_id: shop, action: 'LABEL_PRINT_DENIED', entity_id: shipments.elsewhere },
  });
  assert.equal(audits, 1);
});

test('AC-LBL-02-04 invalid, duplicate-key and oversized bodies get the canonical envelope', async () => {
  const ready = shipments.ready;
  denied(await print(owner, { shipment_ids: [ready, ready] }), 400, 'VALIDATION_ERROR');
  denied(await print(owner, { shipment_ids: [] }), 400, 'VALIDATION_ERROR');
  const letter = { shipment_ids: [ready], paper_size: 'LETTER' };
  denied(await print(owner, letter), 400, 'VALIDATION_ERROR');
  denied(await print(owner, '{"shipment_ids":'), 400, 'VALIDATION_ERROR');
  const twice = `{"shipment_ids":[],"shipment_ids":["${ready}"]}`;
  denied(await print(owner, twice), 400, 'VALIDATION_ERROR');
  denied(await print(owner, `{"x":"${'a'.repeat(9000)}"}`), 413, 'PAYLOAD_TOO_LARGE');
  assert.equal(await recorded(ready), 3);
});

test('AC-LBL-02-05 no session, no permission or a revoked session are refused', async () => {
  const body = { shipment_ids: [shipments.ready] };
  denied(await print(null, body), 401, 'UNAUTHENTICATED');
  denied(await print(ops, body), 403, 'FORBIDDEN');
  // D1: a malformed, duplicate-key or oversized body is judged only after 401/403.
  const twice = `{"shipment_ids":[],"shipment_ids":[]}`;
  for (const bad of ['{', twice, `{"x":"${'a'.repeat(9000)}"}`]) {
    denied(await print(null, bad), 401, 'UNAUTHENTICATED');
    denied(await print(ops, bad), 403, 'FORBIDDEN');
  }
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await print(ended.token, body);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
