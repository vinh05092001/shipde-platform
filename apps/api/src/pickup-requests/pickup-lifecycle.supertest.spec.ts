import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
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

/** Vietnam (UTC+7) dates: tomorrow is always bookable. */
const vnDate = (days: number) =>
  new Date(Date.now() + 7 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

test('FEAT-PUP-01 A2 pickup lifecycle over HTTP + PostgreSQL', async (t) => {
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
  const { applyQueryParser } = await import('../query-parser');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [PickupRequestsModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  applyQueryParser(app);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;

  const merchants: string[] = [];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      // Only this run's shops; handovers and their items cascade from their pickup requests.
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

  const place = { name: 'K', contact_name: 'F', contact_phone: 'F', address_line: 'F', city: 'F' };
  const warehouse = (merchant_id: string) =>
    db.warehouse.create({
      data: { ...place, merchant_id, code: randomUUID(), district: 'F', address_json: {} },
    });

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({
      data: { id: merchantId, name: 'Pickup lifecycle test', code: merchantId },
    });
    merchants.push(merchantId);
    const [w1, w2] = [await warehouse(merchantId), await warehouse(merchantId)];
    const ghn = { carrier_code: 'GHN', label: 'GHN', encrypted_credentials: 'x' } as const;
    const acc = await db.carrierAccount.create({ data: { ...ghn, merchant_id: merchantId } });
    return { merchantId, w1, w2, acc: acc.id };
  }
  type Shop = Awaited<ReturnType<typeof shop>>;

  /** A carrier-created shipment awaiting pickup; the warehouse is stored by code. */
  async function shipment(s: Shop, warehouseCode = s.w1.code) {
    const order = await db.order.create({
      data: {
        merchant_id: s.merchantId,
        order_code: `PUP1A2-${randomUUID()}`,
        ...{ recipient_name: 'F', recipient_phone: '0000000000', recipient_province: 'F' },
        recipient_address: 'F',
        created_at: new Date(),
      },
    });
    const row = await db.shipment.create({
      data: {
        merchant_id: s.merchantId,
        order_id: order.id,
        order_code: order.order_code,
        carrier_code: 'GHN',
        carrier_account_id: s.acc,
        tracking_code: `PUP1A2${randomUUID().replaceAll('-', '').toUpperCase()}`,
        warehouse_id: warehouseCode,
        current_status: 'DRAFT',
      },
    });
    return row.id;
  }

  /** A member of the shop; the warehouse grants matter only below Owner. */
  async function member(mid: string, role: RoleEnum = 'OWNER', wh: string[] = []) {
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
        carrier_account_scopes: ['*'],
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
      list: (query: string) => http().get(`${route}?${query}`).set('Authorization', auth),
      cancel: (id: string) => http().post(`${route}/${id}/cancel`).set('Authorization', auth),
      read: (id: string) => http().get(`${route}/${id}`).set('Authorization', auth),
      book: (shipment_ids: string[], shift = 'MORNING') =>
        http()
          .post(route)
          .set('Authorization', auth)
          .set('Idempotency-Key', `pup01a2-${randomUUID()}`)
          .send({ shipment_ids, pickup_date: tomorrow, shift }),
      handover: (id: string, ids: string[]) =>
        http()
          .post(`${route}/${id}/handover`)
          .set('Authorization', auth)
          .set('Idempotency-Key', `pup01a2-${randomUUID()}`)
          .send({ handed_over_shipment_ids: ids }),
    };
  }

  const tomorrow = vnDate(1);
  const A = await shop();
  const ownerA = await member(A.merchantId);

  await t.test(
    'AC-PUP-01-10: a cancel releases the shipments once; they can be booked again',
    async () => {
      const [s1, s2] = [await shipment(A), await shipment(A)];
      const booked = await ownerA.book([s1, s2]).expect(201);
      const id = booked.body.data.id;
      const res = await ownerA.cancel(id).expect(200);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.equal(res.body.data.status, 'CANCELLED');
      assert.ok(res.body.data.cancelled_at);
      assert.ok(res.body.data.cancelled_by);
      assert.deepEqual(res.body.data.shipment_ids, [s1, s2].sort());
      const again = await ownerA.cancel(id.toUpperCase()).expect(200);
      assert.deepEqual(again.body.data, res.body.data);
      const where = { entity_id: id, action: 'PICKUP_REQUEST_CANCEL' };
      assert.equal(await db.auditLog.count({ where }), 1);
      const open = { pickup_request_id: id, released_at: null };
      assert.equal(await db.pickupRequestItem.count({ where: open }), 0);
      await ownerA.book([s1, s2], 'AFTERNOON').expect(201);
    }
  );

  await t.test('AC-PUP-01-11: handed over and cancelled requests are final', async () => {
    const s3 = await shipment(A);
    const id = (await ownerA.book([s3]).expect(201)).body.data.id;
    // Due only on the pickup date: move this request to today so its handover is accepted.
    const today = vnDate(0);
    await db.pickupRequest.update({
      where: { id },
      data: { pickup_date: new Date(`${today}T00:00:00Z`) },
    });
    await ownerA.handover(id, [s3]).expect(201);
    assert.equal((await ownerA.read(id).expect(200)).body.data.status, 'HANDED_OVER');
    const refused = await ownerA.cancel(id).expect(409);
    assert.equal(refused.body.error.code, 'PICKUP_CANCEL_NOT_ALLOWED');
    const s4 = await shipment(A);
    const other = (await ownerA.book([s4]).expect(201)).body.data.id;
    await ownerA.cancel(other).expect(200);
    await db.pickupRequest.update({
      where: { id: other },
      data: { pickup_date: new Date(`${today}T00:00:00Z`) },
    });
    const late = await ownerA.handover(other, [s4]).expect(409);
    assert.equal(late.body.error.code, 'PICKUP_NOT_OPEN');
    assert.equal(await db.pickupHandover.count({ where: { pickup_request_id: other } }), 0);
  });

  await t.test('AC-PUP-01-11: other shops and out-of-scope keepers cannot cancel', async () => {
    const id = (await ownerA.book([await shipment(A)]).expect(201)).body.data.id;
    await request(app.getHttpServer()).post(`${route}/${id}/cancel`).expect(401);
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const foreign = await ownerB.cancel(id).expect(404);
    assert.equal(foreign.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.ok(foreign.body.meta.correlation_id);
    const keeper = await member(A.merchantId, 'WAREHOUSE', [A.w2.code]);
    await keeper.cancel(id).expect(404);
    await ownerA.cancel('%FF').expect(404);
    const http = request(app.getHttpServer()).post(`${route}/${id}/cancel`);
    await http.type('application/json').send('{}').expect(400);
    assert.equal((await ownerA.read(id).expect(200)).body.data.status, 'REQUESTED');
  });

  await t.test('AC-PUP-01-12: the day list is scoped, filtered, ordered and paged', async () => {
    const C = await shop();
    const ownerC = await member(C.merchantId);
    const w1 = (await ownerC.book([await shipment(C)], 'EVENING').expect(201)).body.data.id;
    const w2 = (await ownerC.book([await shipment(C, C.w2.code)]).expect(201)).body.data.id;
    const all = await ownerC.list(`pickup_date=${tomorrow}`).expect(200);
    assert.equal(all.headers['cache-control'], 'private, no-store');
    assert.deepEqual(
      all.body.data.map((r: { id: string }) => r.id),
      [w2, w1]
    );
    assert.equal(all.body.meta.next_cursor, null);
    const first = await ownerC.list(`pickup_date=${tomorrow}&limit=1`).expect(200);
    assert.deepEqual(
      first.body.data.map((r: { id: string }) => r.id),
      [w2]
    );
    const cursor = encodeURIComponent(first.body.meta.next_cursor);
    const second = await ownerC.list(`pickup_date=${tomorrow}&limit=1&cursor=${cursor}`);
    assert.deepEqual(
      second.body.data.map((r: { id: string }) => r.id),
      [w1]
    );
    const byWarehouse = await ownerC.list(`pickup_date=${tomorrow}&warehouse_id=${C.w1.id}`);
    assert.deepEqual(
      byWarehouse.body.data.map((r: { id: string }) => r.id),
      [w1]
    );
    await ownerC.cancel(w1).expect(200);
    const cancelled = await ownerC.list(`pickup_date=${tomorrow}&status=CANCELLED`);
    assert.deepEqual(
      cancelled.body.data.map((r: { id: string }) => r.id),
      [w1]
    );
    const keeper = await member(C.merchantId, 'WAREHOUSE', [C.w2.code]);
    const scoped = await keeper.list(`pickup_date=${tomorrow}`).expect(200);
    assert.deepEqual(
      scoped.body.data.map((r: { id: string }) => r.id),
      [w2]
    );
    const ownerB = await member((await shop()).merchantId);
    assert.deepEqual((await ownerB.list(`pickup_date=${tomorrow}`).expect(200)).body.data, []);
    const bad = await ownerC.list('pickup_date=x&pickup_date=y&limit=0&phone=09').expect(400);
    const fields = bad.body.error.fields.map(
      (f: { field: string; code: string }) => `${f.field}:${f.code}`
    );
    assert.deepEqual(fields, ['query:UNKNOWN_FIELD', 'pickup_date:REPEATED', 'limit:INVALID']);
    await request(app.getHttpServer()).get(`${route}?pickup_date=${tomorrow}`).expect(401);
  });
});
