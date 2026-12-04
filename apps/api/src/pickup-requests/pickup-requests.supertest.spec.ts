import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/pickup-requests';

/** .env.example's database: used only on GitHub Actions, whose runner owns it. */
const CI_URL = 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public';

/** Fails closed: only a postgres URL naming a host and a database is used. */
function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim() || (process.env.GITHUB_ACTIONS === 'true' && CI_URL);
  const u = url && URL.canParse(url) ? new URL(url) : null;
  const ok = !!u && /^postgres(?:ql)?:$/.test(u.protocol) && !!u.hostname && u.pathname.length > 1;
  assert.ok(url && ok, 'Inject DATABASE_URL for a dedicated PostgreSQL test database');
  return url;
}

/** Tomorrow in Vietnam (UTC+7): always bookable, whatever the hour the suite runs. */
const tomorrow = new Date(Date.now() + 7 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);

test('FEAT-PUP-01 pickup requests over HTTP + PostgreSQL', async (t) => {
  const url = databaseUrl();
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  t.after(() => {
    const restore = (name: string, value?: string) =>
      value === undefined ? delete process.env[name] : (process.env[name] = value);
    restore('DATABASE_URL', inherited.url);
    restore('AUTH_TOKEN_SECRET', inherited.key);
  });

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { PickupRequestsModule } = await import('./pickup-requests.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [PickupRequestsModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;

  const merchants: string[] = [];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.pickupRequest.deleteMany({ where: { merchant_id } });
      await db.shipment.deleteMany({ where: { merchant_id } });
      await db.order.deleteMany({ where: { merchant_id } });
      await db.carrierAccount.deleteMany({ where: { merchant_id } });
      await db.deviceSession.deleteMany({ where: { merchant_id } });
      await db.user.deleteMany({ where: { merchant_id } });
      await db.warehouse.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: merchant_id } });
    } finally {
      await app.close();
    }
  });

  async function warehouse(merchant_id: string) {
    return db.warehouse.create({
      data: {
        merchant_id,
        name: 'Kho thử',
        code: randomUUID(),
        contact_name: 'Fixture',
        contact_phone: 'synthetic',
        address_line: 'Fixture',
        district: 'Fixture',
        city: 'Fixture',
        address_json: {},
      },
    });
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Pickup test', code: merchantId } });
    merchants.push(merchantId);
    const [w1, w2] = [await warehouse(merchantId), await warehouse(merchantId)];
    const account = async () =>
      (
        await db.carrierAccount.create({
          data: {
            merchant_id: merchantId,
            carrier_code: 'GHN',
            label: randomUUID(),
            encrypted_credentials: 'x',
          },
        })
      ).id;
    return { merchantId, w1, w2, acc1: await account(), acc2: await account() };
  }

  /** A carrier-created shipment; the warehouse is stored by code, as legacy rows do. */
  async function shipment(
    merchant_id: string,
    warehouseCode: string,
    carrier_account_id: string,
    current_status: ShipmentStatusEnum = 'DRAFT'
  ) {
    const order = await db.order.create({
      data: {
        merchant_id,
        order_code: `PUP-${randomUUID()}`,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        created_at: new Date(),
      },
    });
    const row = await db.shipment.create({
      data: {
        merchant_id,
        order_id: order.id,
        order_code: order.order_code,
        carrier_code: 'GHN',
        carrier_account_id,
        tracking_code: `PUP${randomUUID().replaceAll('-', '').toUpperCase()}`,
        warehouse_id: warehouseCode,
        current_status,
      },
    });
    return row.id;
  }

  /** A member of the shop; the warehouse and carrier-account grants matter only below Owner. */
  async function member(mid: string, role: RoleEnum = 'OWNER', wh: string[] = [], acc = ['*']) {
    const [userId, sessionId] = [randomUUID(), randomUUID()];
    await db.user.create({
      data: {
        id: userId,
        merchant_id: mid,
        role,
        status: 'active',
        full_name: 'Test user',
        password_hash: randomUUID(),
        warehouse_scopes: wh,
        carrier_account_scopes: acc,
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid, role, st: 'ACTIVE' },
      signingKey,
      300
    );
    await db.deviceSession.create({
      data: {
        id: sessionId,
        merchant_id: mid,
        user_id: userId,
        device_id: randomUUID(),
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    const auth = `Bearer ${token}`;
    const http = () => request(app.getHttpServer());
    return {
      get: (id: string) => http().get(`${route}/${id}`).set('Authorization', auth),
      // A string body is sent as raw JSON text, so malformed and oversized bodies reach the parser.
      post: (body: object | string, key?: string) => {
        const req = http().post(route).set('Authorization', auth).type('application/json');
        return (key ? req.set('Idempotency-Key', key) : req).send(body);
      },
    };
  }

  const key = () => `pup01-${randomUUID()}`;
  const batch = (shipment_ids: string[]) => ({
    shipment_ids,
    pickup_date: tomorrow,
    shift: 'MORNING',
  });
  const A = await shop();
  const ownerA = await member(A.merchantId);
  const s1 = await shipment(A.merchantId, A.w1.code, A.acc1);
  const s2 = await shipment(A.merchantId, A.w1.code, A.acc1);
  let requestId = '';

  await t.test('AC-PUP-01-01: a batch is recorded as REQUESTED and reads back', async () => {
    const created = await ownerA.post(batch([s2, s1]), key()).expect(201);
    requestId = created.body.data.id;
    const read = await ownerA.get(requestId).expect(200);
    assert.equal(read.headers['cache-control'], 'private, no-store');
    assert.equal(read.headers.etag, undefined);
    assert.deepEqual(read.body.data, created.body.data);
    assert.deepEqual(read.body.data, {
      ...read.body.data,
      status: 'REQUESTED',
      carrier_account_id: A.acc1,
      carrier_code: 'GHN',
      warehouse_id: A.w1.id,
      pickup_date: tomorrow,
      shift: 'MORNING',
      window_start: new Date(`${tomorrow}T01:00:00Z`).toISOString(),
      window_end: new Date(`${tomorrow}T05:00:00Z`).toISOString(),
      shipment_ids: [s1, s2].sort(),
    });
  });

  await t.test('AC-PUP-01-02: one key names one request; mixed batches are refused', async () => {
    const s3 = await shipment(A.merchantId, A.w1.code, A.acc1);
    const k = key();
    const first = await ownerA.post(batch([s3]), k).expect(201);
    const again = await ownerA.post(batch([s3.toUpperCase()]), k).expect(201);
    assert.equal(again.body.data.id, first.body.data.id);
    const changed = await ownerA.post({ ...batch([s3]), shift: 'EVENING' }, k).expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    await ownerA.post(batch([s3]), undefined).expect(400);
    const other = await shipment(A.merchantId, A.w1.code, A.acc2);
    const elsewhere = await shipment(A.merchantId, A.w2.code, A.acc1);
    const s4 = await shipment(A.merchantId, A.w1.code, A.acc1);
    const mixed = await ownerA.post(batch([s4, other]), key()).expect(400);
    assert.equal(mixed.body.error.fields[0].code, 'MIXED_CARRIER_ACCOUNT');
    const split = await ownerA.post(batch([s4, elsewhere]), key()).expect(400);
    assert.equal(split.body.error.fields[0].code, 'MIXED_WAREHOUSE');
    assert.equal(await db.pickupRequestItem.count({ where: { shipment_id: s4 } }), 0);
  });

  await t.test('AC-PUP-01-03: requested or picked shipments are refused by index', async () => {
    const picked = await shipment(A.merchantId, A.w1.code, A.acc1, 'PICKING');
    const res = await ownerA.post(batch([picked, s1]), key()).expect(409);
    assert.equal(res.body.error.code, 'PICKUP_NOT_ALLOWED');
    assert.deepEqual(
      res.body.error.fields.map((f: { field: string; code: string }) => `${f.field}:${f.code}`),
      ['shipment_ids[0]:NOT_AWAITING_PICKUP', 'shipment_ids[1]:ALREADY_REQUESTED']
    );
  });

  await t.test('AC-PUP-01-05: another shop reaches neither shipments nor requests', async () => {
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const s6 = await shipment(A.merchantId, A.w1.code, A.acc1);
    for (const res of [await ownerB.post(batch([s6]), key()), await ownerB.get(requestId)]) {
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
      assert.ok(res.body.meta.correlation_id);
    }
    assert.equal(await db.pickupRequest.count({ where: { merchant_id: B.merchantId } }), 0);
  });

  await t.test(
    'AC-PUP-01-06: session, permission and warehouse scope gate every route',
    async () => {
      await request(app.getHttpServer()).get(`${route}/${requestId}`).expect(401);
      const ops = await member(A.merchantId, 'OPS_CSKH', ['*']);
      await ops.get(requestId).expect(403);
      await ops.post(batch([await shipment(A.merchantId, A.w1.code, A.acc1)]), key()).expect(403);
      const keeper = await member(A.merchantId, 'WAREHOUSE', [A.w2.code]);
      await keeper.get(requestId).expect(404);
      await keeper
        .post(batch([await shipment(A.merchantId, A.w1.code, A.acc1)]), key())
        .expect(404);
      const own = await keeper
        .post(batch([await shipment(A.merchantId, A.w2.code, A.acc1)]), key())
        .expect(201);
      // A keeper granted W2 and carrier account acc2 only reaches no acc1 shipment or request.
      const narrow = await member(A.merchantId, 'WAREHOUSE', [A.w2.code], [A.acc2]);
      await narrow.get(own.body.data.id).expect(404);
      await narrow
        .post(batch([await shipment(A.merchantId, A.w2.code, A.acc1)]), key())
        .expect(404);
    }
  );

  await t.test('AC-PUP-01-07: malformed, duplicate-key, oversized bodies and bad ids', async () => {
    const malformed = await ownerA.post('{"shipment_ids":', key()).expect(400);
    assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
    const dup = await ownerA.post(`{"shift":"MORNING","shift":"EVENING"}`, key()).expect(400);
    assert.equal(dup.body.error.fields[0].code, 'INVALID_JSON');
    const huge = await ownerA.post(JSON.stringify({ pad: 'x'.repeat(20_000) }), key()).expect(413);
    assert.equal(huge.body.error.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(huge.body.meta.correlation_id, huge.headers['x-correlation-id']);
    const odd = await ownerA.get('%FF').expect(404);
    assert.equal(odd.body.error.code, 'RESOURCE_NOT_FOUND');
  });
});
