import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { LateDeliveryCheckResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let scoped: string;
let warehouseRole: string;
let otherOwner: string;
let account: string;

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Batch B1: COD 0 on every line; fees 1000 per line = 5000.
const line = (waybill: string, day: string) =>
  `${waybill},,B1,2026-11-${day},0,1000,0,0,0,0,0,500,0,5000`;
/** One statement file per reporting day (another file hash, so a separate import). */
const WAYBILLS = ['AUD6-ONTIME', 'AUD6-LATE', 'AUD6-NOEVENTS', 'AUD6-MOVING', 'AUD6-NONE'];
const csv = (day: string) => [HEADER, ...WAYBILLS.map((w) => line(w, day))].join('\r\n');
const T0 = new Date('2026-11-20T08:00:00.000Z');
const hours = (h: number) => new Date(T0.getTime() + h * 3_600_000);

async function session(merchant: string, role: RoleEnum, warehouse_scopes = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Late delivery fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
      carrier_account_scopes: ['*'],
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

/** `events` are `STATUS:hours` tracking milestones after T0, e.g. `IN_TRANSIT:0`. */
async function shipment(code: string, status: ShipmentStatusEnum, events: string[] = []) {
  const wh = 'WH-A';
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_code: `SO-${code}`,
      created_at: new Date(),
      recipient_name: 'Fixture',
      recipient_phone: '0900000000',
      recipient_province: 'Hà Nội',
      recipient_address: 'Fixture',
    },
  });
  const created = await db.shipment.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: code,
      current_status: status,
    },
  });
  const data = events.map((raw_status) => {
    const [normalized_status, at] = raw_status.split(':') as [ShipmentStatusEnum, string];
    const occurred_at = hours(Number(at));
    return {
      shipment_id: created.id,
      raw_status,
      normalized_status,
      occurred_at,
      source: 'WEBHOOK',
    };
  });
  await db.shipmentEvent.createMany({ data });
}

async function stage(token: string, content: string) {
  const res = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ carrier_account_id: account, file_name: 'late.csv', content }));
  assert.ok([200, 201].includes(res.status), `staging failed: ${res.status}`);
  return res.body.data as { id: string; status: string };
}

const check = (token: string | null, id: string, query = '?reference_hours=48') => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/carrier-statements/imports/${id}/late-delivery-findings${query}`)
    .set('x-correlation-id', randomUUID());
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
    !parsed.protocol.startsWith('postgres') ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Late delivery Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024, 64 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Late delivery shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  scoped = await session(shop, 'ACCOUNTANT', ['WH-B']);
  warehouseRole = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  // The account belongs to WH-B, so the WH-B accountant reaches the import; the shipments sit in
  // WH-A, outside that grant (AC-AUD-06-05).
  const whB = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: 'WH-B',
      name: 'Warehouse B',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      warehouse_id: whB.id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
      environment: 'sandbox',
    },
  });
  account = row.id;
  await shipment('AUD6-ONTIME', 'DELIVERED', ['IN_TRANSIT:0', 'DELIVERED:24']);
  const late = ['IN_TRANSIT:0', 'OUT_FOR_DELIVERY:30', 'OUT_FOR_DELIVERY:60', 'DELIVERED:72'];
  await shipment('AUD6-LATE', 'DELIVERED', late);
  await shipment('AUD6-NOEVENTS', 'DELIVERED');
  await shipment('AUD6-MOVING', 'IN_TRANSIT', ['IN_TRANSIT:0']);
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

test('AC-AUD-06-03 an accountant checks a staged statement once per reference', async () => {
  const { id, status } = await stage(owner, csv('30'));
  assert.equal(status, 'STAGED');
  const correlation = randomUUID();
  const res = await check(accountant, id).set('x-correlation-id', correlation);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data, meta } = res.body as LateDeliveryCheckResponse;
  assert.equal(meta.correlation_id, correlation);
  assert.equal(data.import_id, id);
  assert.equal(data.reference_hours, 48);
  assert.equal(data.evidence_level, 'SUSPECTED');
  assert.deepEqual(data.unverified_evidence, ['DELIVERY_POLICY', 'DELAY_CAUSE']);
  // ONTIME, LATE, NOEVENTS (UNVERIFIABLE), MOVING (NOT_DELIVERED), NONE (NO_SHIPMENT): one each.
  assert.deepEqual(Object.values(data.counts), [1, 1, 1, 1, 1]);
  assert.deepEqual(
    { ...data.findings[0], shipment_id: undefined },
    {
      row_number: 2,
      waybill: 'AUD6-LATE',
      shipment_id: undefined,
      outcome: 'LATE_SUSPECTED',
      evidence_level: 'SUSPECTED',
      picked_up_at: hours(0).toISOString(),
      delivered_at: hours(72).toISOString(),
      transit_minutes: 72 * 60,
      over_minutes: 24 * 60,
      delivery_attempts: 2,
    }
  );
  const count = (reference_hours: number) =>
    db.lateDeliveryFinding.count({ where: { import_id: id, merchant_id: shop, reference_hours } });
  assert.equal(await count(48), 5);
  const audit = await db.auditLog.findFirstOrThrow({
    where: {
      merchant_id: shop,
      entity_id: id,
      action: 'carrier_statement_import.late_delivery_checked',
    },
  });
  assert.equal(audit.reason, `correlation_id:${correlation}`);
  assert.equal(JSON.stringify(audit.new_value).includes('AUD6'), false);

  const again = await check(owner, id);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.data, data, 'the stored results come back unchanged');
  assert.equal(await count(48), 5);

  const wider = await check(owner, id, '?reference_hours=72');
  assert.equal(wider.status, 201, 'another reference is its own stored result');
  assert.equal(wider.body.data.counts.LATE_SUSPECTED, 0, 'exactly the reference is on time');
  assert.equal(await count(72), 5);
});

test('AC-AUD-06-04 BLOCKED, foreign, unknown and malformed imports are refused', async () => {
  const blocked = await stage(owner, csv('29').replace(/,0,5000/g, ',1,5000'));
  assert.equal(blocked.status, 'BLOCKED');
  denied(await check(owner, blocked.id), 409, 'IMPORT_NOT_STAGED');
  const staged = await stage(owner, csv('28'));
  denied(await check(otherOwner, staged.id), 404, 'RESOURCE_NOT_FOUND');
  denied(await check(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await check(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  denied(await check(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(await db.lateDeliveryFinding.count({ where: { merchant_id: other } }), 0);
});

test('AC-AUD-06-05 scope, permission, session, query and body are checked', async () => {
  const { id } = await stage(owner, csv('27'));
  denied(await check(scoped, id), 403, 'FORBIDDEN');
  denied(await check(warehouseRole, id), 403, 'FORBIDDEN');
  denied(await check(null, id), 401, 'UNAUTHENTICATED');
  denied(await check(owner, id, ''), 400, 'VALIDATION_ERROR');
  denied(await check(owner, id, '?reference_hours=721'), 400, 'VALIDATION_ERROR');
  denied(await check(owner, id, '?reference_hours=48&x=1'), 400, 'VALIDATION_ERROR');
  const withBody = await check(owner, id).set('Content-Type', 'application/json').send('{}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(await db.lateDeliveryFinding.count({ where: { import_id: id } }), 0);
});
