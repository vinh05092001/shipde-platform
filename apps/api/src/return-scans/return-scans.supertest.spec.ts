import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/returns/scans';
const SITE = {
  contact_name: 'F',
  contact_phone: 'synthetic',
  address_line: 'F',
  district: 'F',
  city: 'F',
};

/** Fails closed: only a PostgreSQL URL naming a host and a database is used. */
function databaseUrl(): string {
  // The isolated gate injects DATABASE_URL. GitHub Actions copies .env.example without exporting it,
  // and that database belongs to the runner, so only there the .env.example URL is used.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  assert.ok(
    parsed &&
      /^postgres(?:ql)?:$/.test(parsed.protocol) &&
      parsed.hostname &&
      parsed.pathname.length > 1,
    'Inject DATABASE_URL for a dedicated PostgreSQL test database'
  );
  return url as string;
}

test('FEAT-RET-02 return scan receipt over HTTP + PostgreSQL', async (t) => {
  const url = databaseUrl();
  // Config validation and PrismaService read the environment, so bind it before importing the app.
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  const restore = (name: string, value?: string) =>
    value === undefined ? delete process.env[name] : (process.env[name] = value);
  t.after(() => [
    restore('DATABASE_URL', inherited.url),
    restore('AUTH_TOKEN_SECRET', inherited.key),
  ]);

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { ReturnScansModule } = await import('./return-scans.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [ReturnScansModule] })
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

  // Every fixture belongs to a shop this run created; cleanup touches only those shops.
  const merchants: string[] = [];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.returnRecord.deleteMany({ where: { merchant_id } });
      await db.shipment.deleteMany({ where: { merchant_id } });
      await db.carrierAccount.deleteMany({ where: { merchant_id } });
      await db.order.deleteMany({ where: { merchant_id } });
      await db.deviceSession.deleteMany({ where: { merchant_id } });
      await db.user.deleteMany({ where: { merchant_id } });
      await db.warehouse.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: merchant_id } });
    } finally {
      await app.close();
    }
  });

  async function warehouse(merchant_id: string) {
    const row = await db.warehouse.create({
      data: {
        ...{ merchant_id, name: 'Kho thử', code: randomUUID(), address_json: {} },
        ...SITE,
      },
    });
    return row.id;
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Return test', code: merchantId } });
    merchants.push(merchantId);
    const data = { merchant_id: merchantId, carrier_code: 'GHN' as const, label: 'ret02' };
    const account = await db.carrierAccount.create({
      data: { ...data, encrypted_credentials: 'x' },
    });
    const [w1, w2] = [await warehouse(merchantId), await warehouse(merchantId)];
    return { merchantId, account: account.id, w1, w2 };
  }

  type Shop = Awaited<ReturnType<typeof shop>>;

  /** A shipment of the shop with a per-run unique upper-case waybill. */
  async function parcel(s: Shop, warehouse_id: string, current_status: ShipmentStatusEnum) {
    const order = await db.order.create({
      data: {
        merchant_id: s.merchantId,
        warehouse_id,
        order_code: `RET02-${randomUUID()}`,
        ...{ recipient_name: 'Fixture', recipient_phone: '0900000000', created_at: new Date() },
        ...{ recipient_province: 'Fixture', recipient_address: 'Fixture' },
      },
    });
    const tracking_code = `R2${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
    const row = await db.shipment.create({
      data: {
        merchant_id: s.merchantId,
        ...{ order_id: order.id, order_code: order.order_code, carrier_code: 'GHN' },
        ...{ carrier_account_id: s.account, tracking_code, warehouse_id, current_status },
      },
    });
    return { id: row.id, waybill: tracking_code };
  }

  async function member(
    merchantId: string,
    role: RoleEnum = 'OWNER',
    warehouse_scopes: string[] = []
  ) {
    const [userId, sessionId] = [randomUUID(), randomUUID()];
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        ...{ role, status: 'active', full_name: 'Test user', password_hash: randomUUID() },
        warehouse_scopes,
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role, st: 'ACTIVE' },
      signingKey,
      300
    );
    await db.deviceSession.create({
      data: {
        id: sessionId,
        merchant_id: merchantId,
        user_id: userId,
        device_id: randomUUID(),
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    const auth = `Bearer ${token}`;
    return {
      userId,
      sessionId,
      // A string body is sent as raw JSON text, so malformed and duplicate-key bodies reach the reader.
      scan: (body: object | string, key?: string, type = 'application/json') => {
        const req = request(app.getHttpServer()).post(route).set('Authorization', auth).type(type);
        return (key ? req.set('Idempotency-Key', key) : req).send(body);
      },
      // FEAT-RET-02 A2 (D10): read one receipt; the id is sent as written, even undecodable.
      receipt: (id: string) =>
        request(app.getHttpServer()).get(`${route}/${id}`).set('Authorization', auth),
    };
  }

  const key = () => `ret02-${randomUUID()}`;
  const A = await shop();
  const B = await shop();
  const ownerA = await member(A.merchantId);
  const ownerB = await member(B.merchantId);
  const receipts = (shipment_id: string) => db.returnRecord.count({ where: { shipment_id } });

  await t.test('AC-RET-02-01: scanning a returning parcel records its receipt', async () => {
    const p = await parcel(A, A.w1, 'RETURNING');
    const res = await ownerA.scan({ waybill: p.waybill.toLowerCase() }, key()).expect(201);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.deepEqual(res.body.data, {
      ...res.body.data,
      shipment_id: p.id,
      waybill: p.waybill,
      carrier_code: 'GHN',
      status: 'SCANNED',
      received_by: ownerA.userId,
    });
    const rows = await db.returnRecord.findMany({ where: { shipment_id: p.id } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].received_at?.toISOString(), res.body.data.received_at);
    const audit = await db.auditLog.findFirst({
      where: { merchant_id: A.merchantId, entity_id: rows[0].id, action: 'RETURN_SCAN_RECEIVE' },
    });
    assert.deepEqual(Object.keys(audit?.new_value as object).sort(), [
      'correlation_id',
      'shipment_id',
    ]);
  });

  await t.test('AC-RET-02-02: duplicate scans create exactly one receipt', async () => {
    const p = await parcel(A, A.w1, 'RETURNED');
    const k = key();
    const first = await ownerA.scan({ waybill: p.waybill }, k).expect(201);
    // The offline queue resends the same scan after a lost response: the same receipt comes back.
    const replay = await ownerA.scan({ waybill: p.waybill }, k).expect(201);
    assert.deepEqual(replay.body.data, first.body.data);
    // Another device scans the same parcel: blocked, pointing at the existing receipt.
    const again = await ownerA.scan({ waybill: p.waybill }, key()).expect(409);
    assert.equal(again.body.error.code, 'RETURN_ALREADY_RECEIVED');
    assert.equal(again.body.error.receipt_id, first.body.data.id);
    const other = await parcel(A, A.w1, 'RETURNING');
    const reused = await ownerA.scan({ waybill: other.waybill }, k).expect(409);
    assert.equal(reused.body.error.code, 'IDEMPOTENCY_CONFLICT');
    // Two devices race on one parcel: one receipt, the other is refused.
    const race = await parcel(A, A.w1, 'RETURNING');
    const send = () => ownerA.scan({ waybill: race.waybill }, key());
    const statuses = (await Promise.all([send(), send()])).map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409]);
    assert.deepEqual([await receipts(race.id), await receipts(p.id)], [1, 1]);
  });

  await t.test('AC-RET-02-03: only the owning shop, in scope, receives a parcel', async () => {
    const p = await parcel(A, A.w2, 'RETURNING');
    // Cross-tenant: shop B's owner cannot see or receive shop A's parcel.
    const foreign = await ownerB.scan({ waybill: p.waybill }, key()).expect(404);
    assert.equal(foreign.body.error.code, 'RESOURCE_NOT_FOUND');
    const scoped = await member(A.merchantId, 'WAREHOUSE', [A.w1]);
    assert.equal(
      (await scoped.scan({ waybill: p.waybill }, key()).expect(404)).body.error.code,
      'RESOURCE_NOT_FOUND'
    );
    const transit = await parcel(A, A.w1, 'IN_TRANSIT');
    const early = await ownerA.scan({ waybill: transit.waybill }, key()).expect(409);
    assert.equal(early.body.error.code, 'RETURN_NOT_EXPECTED');
    await scoped.scan({ waybill: (await parcel(A, A.w1, 'RETURNING')).waybill }, key()).expect(201);
    assert.deepEqual([await receipts(p.id), await receipts(transit.id)], [0, 0]);
  });

  await t.test('AC-RET-02-04: malformed requests get the canonical 400/413/415', async () => {
    const check = async (res: request.Response, status: number, code: string) => {
      assert.equal(res.status, status);
      assert.equal(res.body.error.code, code);
      assert.ok(res.body.meta.correlation_id);
    };
    await check(await ownerA.scan('{"waybill":"A","waybill":"B"}', key()), 400, 'VALIDATION_ERROR');
    await check(await ownerA.scan('{"waybill":', key()), 400, 'VALIDATION_ERROR');
    await check(await ownerA.scan({ waybill: 'x'.repeat(5000) }, key()), 413, 'PAYLOAD_TOO_LARGE');
    await check(await ownerA.scan({ waybill: 'A B' }, key()), 400, 'VALIDATION_ERROR');
    // D2: a numeric waybill, even a fraction, is the validator's `waybill` INVALID.
    const fraction = await ownerA.scan('{"waybill":1.5}', key());
    await check(fraction, 400, 'VALIDATION_ERROR');
    assert.deepEqual(
      fraction.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
      [['waybill', 'INVALID']]
    );
    await check(await ownerA.scan({ waybill: 'ABC' }), 400, 'VALIDATION_ERROR');
    await check(await ownerA.scan('{}', key(), 'text/plain'), 415, 'UNSUPPORTED_MEDIA_TYPE');
  });

  await t.test('AC-RET-02-05: no session, permission or live session is refused', async () => {
    const none = await request(app.getHttpServer()).post(route).send({ waybill: 'A' }).expect(401);
    assert.ok(none.body.meta.correlation_id);
    // D4: valid JSON is never judged before the session guard, a fraction included.
    await request(app.getHttpServer())
      .post(route)
      .type('application/json')
      .send('{"waybill":1.5}')
      .expect(401);
    const finance = await member(A.merchantId, 'ACCOUNTANT');
    const denied = await finance.scan({ waybill: 'NOT-VALIDATED' }, 'short').expect(403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
    // D4: authorization comes before any body check, so a malformed, oversized or non-JSON body
    // tells an anonymous or unpermitted caller nothing beyond 401/403.
    const anonymous = (body: string, type = 'application/json') =>
      request(app.getHttpServer()).post(route).type(type).send(body);
    const bodies: [string, string?][] = [['{"waybill":'], ['x'.repeat(5000)], ['{}', 'text/plain']];
    for (const [body, type] of bodies) {
      assert.equal((await anonymous(body, type).expect(401)).body.error.code, 'UNAUTHENTICATED');
      assert.equal(
        (await finance.scan(body, key(), type).expect(403)).body.error.code,
        'FORBIDDEN'
      );
    }
    const p = await parcel(A, A.w1, 'RETURNING');
    const revoked = await member(A.merchantId);
    await db.deviceSession.update({
      where: { id: revoked.sessionId },
      data: { status: 'REVOKED' },
    });
    const gone = await revoked.scan({ waybill: p.waybill }, key()).expect(401);
    assert.equal(gone.body.error.next_action, 'LOGIN');
    assert.equal(await receipts(p.id), 0);
  });

  await t.test(
    'AC-RET-02-06: an offline scan keeps its device time beside the server time',
    async () => {
      const p = await parcel(A, A.w1, 'RETURNING');
      const k = key();
      const device = new Date(Date.now() - 3 * 60 * 60 * 1000);
      const local = `${new Date(device.getTime() + 7 * 3600_000).toISOString().slice(0, 19)}+07:00`;
      const first = await ownerA
        .scan({ waybill: p.waybill, device_scanned_at: local }, k)
        .expect(201);
      // The +07:00 spelling names the device instant, to the second, and comes back in UTC.
      const instant = new Date(Math.floor(device.getTime() / 1000) * 1000).toISOString();
      assert.equal(first.body.data.device_scanned_at, instant);
      assert.ok(Date.parse(first.body.data.received_at) > device.getTime());
      const row = await db.returnRecord.findFirst({ where: { shipment_id: p.id } });
      assert.equal(row?.device_scanned_at?.toISOString(), first.body.data.device_scanned_at);
      const replay = await ownerA
        .scan({ waybill: p.waybill, device_scanned_at: local }, k)
        .expect(201);
      assert.deepEqual(replay.body.data, first.body.data);
      const moved = { waybill: p.waybill, device_scanned_at: new Date().toISOString() };
      assert.equal(
        (await ownerA.scan(moved, k).expect(409)).body.error.code,
        'IDEMPOTENCY_CONFLICT'
      );
      const plain = await parcel(A, A.w1, 'RETURNING');
      const none = await ownerA.scan({ waybill: plain.waybill }, key()).expect(201);
      assert.equal(none.body.data.device_scanned_at, null);
    }
  );

  await t.test(
    'AC-RET-02-07: a device time without offset or outside the window is 400',
    async () => {
      const p = await parcel(A, A.w1, 'RETURNING');
      const ahead = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const old = new Date(Date.now() - 31 * 24 * 3600_000).toISOString();
      for (const device_scanned_at of [
        '2026-12-04T08:30:00',
        ahead,
        old,
        17,
        '2026-02-30T00:00:00Z',
      ]) {
        const res = await ownerA
          .scan({ waybill: p.waybill, device_scanned_at }, key())
          .set('x-correlation-id', 'ret02-ci-case-17')
          .expect(400);
        assert.equal(res.body.meta.correlation_id, 'ret02-ci-case-17');
        assert.deepEqual(
          res.body.error.fields.map((f: { field: string }) => f.field),
          ['device_scanned_at']
        );
        assert.equal(JSON.stringify(res.body.error).includes(String(device_scanned_at)), false);
      }
      assert.equal(await receipts(p.id), 0);
    }
  );

  await t.test('AC-RET-02-08: a receipt is read by id inside the shop and scope only', async () => {
    const p = await parcel(A, A.w1, 'RETURNING');
    const made = await ownerA.scan({ waybill: p.waybill }, key()).expect(201);
    const id: string = made.body.data.id;
    const read = await ownerA.receipt(id.toUpperCase()).expect(200);
    assert.deepEqual(read.body.data, made.body.data);
    assert.equal(read.headers['cache-control'], 'private, no-store');
    assert.equal(read.headers.etag, undefined);
    const far = await parcel(A, A.w2, 'RETURNING');
    const farId: string = (await ownerA.scan({ waybill: far.waybill }, key()).expect(201)).body.data
      .id;
    const scoped = await member(A.merchantId, 'WAREHOUSE', [A.w1]);
    await scoped.receipt(id).expect(200);
    const unscanned = await db.returnRecord.create({
      data: {
        merchant_id: A.merchantId,
        shipment_id: (await parcel(A, A.w1, 'RETURNING')).id,
        tracking_code: 'X',
      },
    });
    const refusals: [typeof ownerA, string][] = [
      [ownerB, id],
      [scoped, farId],
      [ownerA, unscanned.id],
      [ownerA, randomUUID()],
      [ownerA, 'not-a-uuid'],
      [ownerA, '%FF'],
    ];
    for (const [who, target] of refusals) {
      const res = await who.receipt(target).expect(404);
      assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
    }
    await request(app.getHttpServer()).get(`${route}/${id}`).expect(401);
    await request(app.getHttpServer()).get(`${route}/%FF`).expect(401);
    const finance = await member(A.merchantId, 'ACCOUNTANT');
    assert.equal((await finance.receipt(id).expect(403)).body.error.code, 'FORBIDDEN');
  });
});
