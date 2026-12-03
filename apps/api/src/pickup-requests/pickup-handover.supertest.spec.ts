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

/** Vietnam (UTC+7) dates: yesterday is always due, tomorrow never is. */
const vnDate = (days: number) =>
  new Date(Date.now() + 7 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

test('FEAT-PUP-02 pickup handover over HTTP + PostgreSQL', async (t) => {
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
    await db.merchant.create({ data: { id: merchantId, name: 'Handover test', code: merchantId } });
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
        order_code: `PUP2-${randomUUID()}`,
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
        tracking_code: `PUP2${randomUUID().replaceAll('-', '').toUpperCase()}`,
        warehouse_id: warehouseCode,
        current_status: 'DRAFT',
      },
    });
    return row.id;
  }

  /** A pickup request booked for yesterday (so its handover is due), stored directly. */
  async function booked(s: Shop, shipment_ids: string[], warehouse_id = s.w1.id) {
    const pickup_date = vnDate(-1);
    const start = Date.parse(`${pickup_date}T01:00:00Z`);
    const row = await db.pickupRequest.create({
      data: {
        merchant_id: s.merchantId,
        carrier_account_id: s.acc,
        carrier_code: 'GHN',
        warehouse_id,
        pickup_date: new Date(`${pickup_date}T00:00:00Z`),
        shift: 'MORNING',
        window_start: new Date(start),
        window_end: new Date(start + 4 * 3_600_000),
        idempotency_key: `fixture-${randomUUID()}`,
        request_hash: createHash('sha256').update(randomUUID()).digest('hex'),
        created_by: randomUUID(),
        items: {
          create: shipment_ids.map((shipment_id) => ({ merchant_id: s.merchantId, shipment_id })),
        },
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
      get: (id: string) => http().get(`${route}/${id}/handover`).set('Authorization', auth),
      // A string body is sent as raw JSON text, so malformed and oversized bodies reach the parser.
      post: (id: string, body: object | string, key?: string) => {
        const req = http().post(`${route}/${id}/handover`).set('Authorization', auth);
        const json = req.type('application/json');
        return (key ? json.set('Idempotency-Key', key) : json).send(body);
      },
      book: (shipment_ids: string[], pickup_date: string) =>
        http()
          .post(route)
          .set('Authorization', auth)
          .set('Idempotency-Key', key())
          .send({ shipment_ids, pickup_date, shift: 'MORNING' }),
    };
  }

  const key = () => `pup02-${randomUUID()}`;
  const handed = (ids: string[]) => ({ handed_over_shipment_ids: ids });
  const A = await shop();
  const ownerA = await member(A.merchantId);
  const [s1, s2] = [await shipment(A), await shipment(A)];
  const requestId = await booked(A, [s1, s2]);
  const firstKey = key();

  await t.test('AC-PUP-02-01: expected vs handed over; the missing one is released', async () => {
    const created = await ownerA.post(requestId, handed([s2]), firstKey).expect(201);
    const read = await ownerA.get(requestId).expect(200);
    assert.equal(read.headers['cache-control'], 'private, no-store');
    assert.equal(read.headers.etag, undefined);
    assert.deepEqual(read.body.data, created.body.data);
    const outcome = (id: string) => (id === s1 ? 'MISSING' : 'HANDED_OVER');
    const items = [s1, s2]
      .sort()
      .map((shipment_id) => ({ shipment_id, outcome: outcome(shipment_id) }));
    assert.deepEqual(read.body.data, {
      ...read.body.data,
      pickup_request_id: requestId,
      status: 'PARTIAL',
      expected_count: 2,
      handed_over_count: 1,
      missing_count: 1,
      items,
    });
    // The missing parcel can be booked again; the handed-over one cannot.
    await ownerA.book([s1], vnDate(1)).expect(201);
    await ownerA.book([s2], vnDate(1)).expect(409);
  });

  await t.test('AC-PUP-02-02: one key names one handover; one handover per request', async () => {
    const again = await ownerA.post(requestId, handed([s2.toUpperCase()]), firstKey).expect(201);
    assert.equal(again.body.data.status, 'PARTIAL');
    const changed = await ownerA.post(requestId, handed([]), firstKey).expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    const twice = await ownerA.post(requestId, handed([s2]), key()).expect(409);
    assert.equal(twice.body.error.code, 'HANDOVER_ALREADY_RECORDED');
    await ownerA.post(requestId, handed([s2])).expect(400);
    assert.equal(await db.pickupHandover.count({ where: { pickup_request_id: requestId } }), 1);
  });

  await t.test('AC-PUP-02-03: a shipment outside the request and an early handover', async () => {
    const [s3, s4] = [await shipment(A), await shipment(A)];
    const other = await booked(A, [s3]);
    const res = await ownerA.post(other, handed([s3, s4]), key()).expect(409);
    assert.equal(res.body.error.code, 'HANDOVER_NOT_ALLOWED');
    assert.equal(res.body.error.fields[0].field, 'handed_over_shipment_ids[1]');
    assert.equal(res.body.error.fields[0].code, 'NOT_IN_REQUEST');
    const later = await ownerA.book([s4], vnDate(1)).expect(201);
    const early = await ownerA.post(later.body.data.id, handed([s4]), key()).expect(409);
    assert.equal(early.body.error.code, 'PICKUP_NOT_DUE');
    assert.equal(await db.pickupHandover.count({ where: { pickup_request_id: other } }), 0);
  });

  await t.test('AC-PUP-02-05: another shop reaches no request or handover', async () => {
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const target = await booked(A, [await shipment(A)]);
    for (const res of [await ownerB.post(target, handed([]), key()), await ownerB.get(requestId)]) {
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
      assert.ok(res.body.meta.correlation_id);
    }
    assert.equal(await db.pickupHandover.count({ where: { pickup_request_id: target } }), 0);
  });

  await t.test('AC-PUP-02-06: session, permission and warehouse scope gate routes', async () => {
    await request(app.getHttpServer()).get(`${route}/${requestId}/handover`).expect(401);
    const ops = await member(A.merchantId, 'OPS_CSKH', ['*']);
    await ops.get(requestId).expect(403);
    const target = await booked(A, [await shipment(A)]);
    await ops.post(target, handed([]), key()).expect(403);
    const keeper = await member(A.merchantId, 'WAREHOUSE', [A.w2.code]);
    await keeper.get(requestId).expect(404);
    await keeper.post(target, handed([]), key()).expect(404);
    const s5 = await shipment(A, A.w2.code);
    const own = await booked(A, [s5], A.w2.id);
    const done = await keeper.post(own, handed([s5]), key()).expect(201);
    assert.equal(done.body.data.status, 'COMPLETE');
  });

  await t.test('AC-PUP-02-07: malformed, duplicate-key, oversized bodies and bad ids', async () => {
    const target = await booked(A, [await shipment(A)]);
    const malformed = await ownerA.post(target, '{"handed_over', key()).expect(400);
    assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
    const dup = await ownerA.post(target, '{"a":1,"a":2}', key()).expect(400);
    assert.equal(dup.body.error.fields[0].code, 'INVALID_JSON');
    const huge = await ownerA.post(target, JSON.stringify({ pad: 'x'.repeat(20_000) }), key());
    assert.equal(huge.status, 413);
    assert.equal(huge.body.meta.correlation_id, huge.headers['x-correlation-id']);
    assert.equal((await ownerA.get('%FF')).body.error.code, 'RESOURCE_NOT_FOUND');
    await ownerA.post('%FF', handed([]), key()).expect(404);
    const http = request(app.getHttpServer());
    await http.get(`${route}/${target}/handover`).type('application/json').send('{}').expect(400);
  });
});
