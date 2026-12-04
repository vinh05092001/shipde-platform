import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import request from 'supertest';
import type { CarrierCancelGateway } from './cancel-gateway';

const route = (id: string) => `/api/v1/shipments/${id}/cancel`;
/** A controllable carrier: unwired (the production default), or answering as told. */
const carrier = {
  wired: false,
  cancel: { kind: 'SUCCEEDED' } as unknown,
  state: {} as unknown,
  calls: 0,
};
const fakeGateway: CarrierCancelGateway = {
  supportsCancel: () => carrier.wired,
  supportsLookup: () => carrier.wired,
  cancel: () => (carrier.calls++, Promise.resolve(carrier.cancel)),
  lookup: () => Promise.resolve(carrier.state),
};

test('FEAT-SHP-06 shipment cancel over HTTP + PostgreSQL', async (t) => {
  // The isolated gate injects DATABASE_URL. GitHub Actions copies .env.example without exporting it,
  // and that database belongs to the runner, so only there the .env.example URL is used.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
  const parsed = new URL(url);
  assert.ok(
    /^postgres(ql)?:$/.test(parsed.protocol) && parsed.hostname && parsed.pathname.length > 1
  );
  const { DATABASE_URL, AUTH_TOKEN_SECRET } = process.env;
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  t.after(() => {
    for (const [name, value] of Object.entries({ DATABASE_URL, AUTH_TOKEN_SECRET }))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { CARRIER_CANCEL_GATEWAY } = await import('./cancel-gateway');
  const { ShipmentCancelModule } = await import('./shipment-cancel.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [ShipmentCancelModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .overrideProvider(CARRIER_CANCEL_GATEWAY)
    .useValue(fakeGateway)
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
      // A2: confirmed cancels (AC-03, AC-04) write source-sync outbox rows keyed by merchant.
      for (const m of merchants)
        await db.outboxEvent.deleteMany({
          where: { idempotency_key: { startsWith: `shp06:source-sync:${m}:` } },
        });
      await db.auditLog.deleteMany({ where: { merchant_id } });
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

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Cancel test', code: merchantId } });
    merchants.push(merchantId);
    const warehouses = await db.warehouse.createManyAndReturn({
      data: [1, 2].map(() => ({
        merchant_id: merchantId,
        name: 'Kho thử',
        code: randomUUID(),
        contact_name: 'Fixture',
        contact_phone: 'synthetic',
        address_line: 'Fixture',
        district: 'Fixture',
        city: 'Fixture',
        address_json: {},
      })),
    });
    const account = await db.carrierAccount.create({
      data: {
        merchant_id: merchantId,
        carrier_code: 'GHN',
        label: randomUUID(),
        encrypted_credentials: 'x',
        environment: 'sandbox',
        permission_profile: 'ACTION',
      },
    });
    return { merchantId, w1: warehouses[0], w2: warehouses[1], account: account.id };
  }
  type Shop = Awaited<ReturnType<typeof shop>>;

  async function shipment(s: Shop, status: ShipmentStatusEnum = 'PICKING', warehouse = s.w1.id) {
    const order = await db.order.create({
      data: {
        merchant_id: s.merchantId,
        order_code: `SHP06-${randomUUID()}`,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        created_at: new Date(),
        warehouse_id: warehouse,
      },
    });
    const row = await db.shipment.create({
      data: {
        merchant_id: s.merchantId,
        order_id: order.id,
        order_code: order.order_code,
        carrier_code: 'GHN',
        carrier_account_id: s.account,
        tracking_code: `TRK${randomUUID().replaceAll('-', '').toUpperCase()}`,
        warehouse_id: warehouse,
        current_status: status,
      },
    });
    return row.id;
  }

  async function member(merchantId: string, role: RoleEnum = 'OWNER', scopes: string[] = []) {
    const [userId, sessionId] = [randomUUID(), randomUUID()];
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'Test user',
        password_hash: randomUUID(),
        warehouse_scopes: scopes,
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
    // A string body is sent as raw JSON text, so malformed bodies reach the parser.
    return (id: string, body: object | string, key: string | null = newKey()) => {
      const req = request(app.getHttpServer())
        .post(route(id))
        .set('Authorization', `Bearer ${token}`)
        .type('application/json');
      return (key ? req.set('Idempotency-Key', key) : req).send(body);
    };
  }

  const newKey = () => `shp06-${randomUUID()}`;
  const confirmed = { confirm: true, reason_code: 'CUSTOMER_REQUEST' };
  const A = await shop();
  const ownerA = await member(A.merchantId);
  const status = async (id: string) =>
    (await db.shipment.findUniqueOrThrow({ where: { id } })).current_status;

  await t.test('AC-SHP-06-01: an unconfirmed carrier takes the safe fallback', async () => {
    carrier.wired = false;
    const id = await shipment(A);
    const key = newKey();
    const res = await ownerA(id, confirmed, key).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.deepEqual(
      [res.body.data.status, res.body.data.failure_code, res.body.data.next_action],
      ['MANUAL_REQUIRED', 'CARRIER_UNSUPPORTED', 'CANCEL_ON_CARRIER_PORTAL']
    );
    assert.equal(res.body.data.shipment_status, 'PICKING');
    assert.equal(await status(id), 'PICKING');
    const again = await ownerA(id, confirmed, key).expect(200);
    assert.equal(again.body.data.cancel_request_id, res.body.data.cancel_request_id);
    const changed = await ownerA(id, { ...confirmed, reason_code: 'OTHER' }, key).expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    const audit = await db.auditLog.findMany({
      where: { merchant_id: A.merchantId, entity_id: id },
    });
    assert.deepEqual(
      audit.map((a) => a.action),
      ['SHIPMENT_CANCEL_MANUAL_REQUIRED']
    );
    assert.equal(carrier.calls, 0);
  });

  await t.test('AC-SHP-06-02: no confirmation, no key or a bad body changes nothing', async () => {
    const id = await shipment(A);
    const missing = await ownerA(id, { reason_code: 'OTHER' }).expect(400);
    assert.equal(missing.body.error.fields[0].code, 'CONFIRMATION_REQUIRED');
    await ownerA(id, confirmed, null).expect(400);
    const dup = await ownerA(id, '{"confirm":true,"confirm":true,"reason_code":"OTHER"}').expect(
      400
    );
    assert.equal(dup.body.error.code, 'VALIDATION_ERROR');
    await ownerA(id, '{"confirm":').expect(400);
    assert.equal(await db.shipmentCancelRequest.count({ where: { shipment_id: id } }), 0);
  });

  await t.test('AC-SHP-06-03: a carrier-confirmed cancel moves the shipment once', async () => {
    carrier.wired = true;
    carrier.cancel = { kind: 'SUCCEEDED' };
    const id = await shipment(A);
    const res = await ownerA(id, confirmed).expect(200);
    assert.deepEqual(
      [res.body.data.status, res.body.data.shipment_status],
      ['CANCELLED', 'CANCELLED']
    );
    const events = await db.shipmentEvent.findMany({ where: { shipment_id: id } });
    assert.deepEqual(
      events.map((e) => [e.normalized_status, e.source]),
      [['CANCELLED', 'CANCEL_COMMAND']]
    );
    const repeat = await ownerA(id, confirmed).expect(409);
    assert.equal(repeat.body.error.code, 'SHIPMENT_ALREADY_CANCELLED');
    carrier.cancel = { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' };
    const other = await shipment(A);
    const rejected = await ownerA(other, confirmed).expect(200);
    assert.equal(rejected.body.data.status, 'REJECTED');
    assert.equal(await status(other), 'PICKING');
  });

  await t.test('AC-SHP-06-04: an unknown outcome is reconciled with the same key', async () => {
    carrier.wired = true;
    carrier.cancel = { kind: 'OUTCOME_UNKNOWN' };
    const id = await shipment(A);
    const key = newKey();
    const first = await ownerA(id, confirmed, key).expect(200);
    assert.equal(first.body.data.status, 'OUTCOME_UNKNOWN');
    assert.equal(await status(id), 'PICKING');
    const blocked = await ownerA(id, confirmed).expect(409);
    assert.equal(blocked.body.error.code, 'CANCEL_IN_PROGRESS');
    const calls = carrier.calls;
    // A live waybill does not prove the first cancel failed: no resend, the request stays unknown.
    carrier.state = { kind: 'ACTIVE' };
    const live = await ownerA(id, confirmed, key).expect(200);
    assert.deepEqual(
      [live.body.data.status, live.body.data.attempt, live.body.data.next_action],
      ['OUTCOME_UNKNOWN', 2, 'RETRY_SAME_KEY']
    );
    assert.equal(carrier.calls, calls, 'no resend on a live carrier state');
    assert.equal(await status(id), 'PICKING');
    carrier.state = { kind: 'CANCELLED' };
    const settled = await ownerA(id, confirmed, key).expect(200);
    assert.deepEqual([settled.body.data.status, settled.body.data.attempt], ['CANCELLED', 3]);
    assert.equal(carrier.calls, calls, 'no blind resend');
    assert.equal(await status(id), 'CANCELLED');
  });

  await t.test('AC-SHP-06-05: picked-up and later shipments cannot be cancelled', async () => {
    for (const s of ['IN_TRANSIT', 'DELIVERED'] as const) {
      const res = await ownerA(await shipment(A, s), confirmed).expect(409);
      assert.equal(res.body.error.code, 'SHIPMENT_NOT_CANCELLABLE');
    }
  });

  await t.test('AC-SHP-06-06: tenant, permission and scope gate the cancel', async () => {
    const id = await shipment(A);
    await request(app.getHttpServer()).post(route(id)).send(confirmed).expect(401);
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const foreign = await ownerB(id, confirmed).expect(404);
    assert.equal(foreign.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.ok(foreign.body.meta.correlation_id);
    await ownerB('%FF', confirmed).expect(404);
    await (await member(A.merchantId, 'WAREHOUSE', ['*']))(id, confirmed).expect(403);
    const scoped = await member(A.merchantId, 'OPS_CSKH', [A.w2.code]);
    await scoped(id, confirmed).expect(404);
    assert.equal(await db.shipmentCancelRequest.count({ where: { shipment_id: id } }), 0);
    carrier.wired = false;
    await scoped(await shipment(A, 'PICKING', A.w2.id), confirmed).expect(200);
  });

  await t.test(
    'AC-CAR-03-06: an observe-only account stops the cancel before dispatch',
    async () => {
      carrier.wired = true;
      carrier.cancel = { kind: 'SUCCEEDED' };
      const calls = carrier.calls;
      const id = await shipment(A);
      const key = newKey();
      for (const profile of ['OBSERVE', null]) {
        await db.carrierAccount.update({
          where: { merchant_id_id: { merchant_id: A.merchantId, id: A.account } },
          data: { permission_profile: profile },
        });
        const res = await ownerA(id, confirmed, key).expect(409);
        assert.deepEqual(
          [res.body.error.code, res.body.error.retryable, res.body.error.next_action],
          ['CARRIER_ACTION_NOT_PERMITTED', false, 'GRANT_CARRIER_ACTION']
        );
        assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
      }
      assert.equal(carrier.calls, calls, 'no carrier call');
      assert.equal(await db.shipmentCancelRequest.count({ where: { shipment_id: id } }), 0);
      assert.equal(await status(id), 'PICKING');
      const denied = await db.auditLog.findMany({
        where: { merchant_id: A.merchantId, entity_id: id },
      });
      const facts = denied.map(
        (a) => `${a.action}:${(a.new_value as { permission_profile: unknown }).permission_profile}`
      );
      assert.deepEqual(facts.sort(), [
        'CARRIER_ACTION_DENIED:OBSERVE',
        'CARRIER_ACTION_DENIED:null',
      ]);
      // ACTION lets the same key through to the capability check and the carrier.
      await db.carrierAccount.update({
        where: { merchant_id_id: { merchant_id: A.merchantId, id: A.account } },
        data: { permission_profile: 'ACTION' },
      });
      const sent = await ownerA(id, confirmed, key).expect(200);
      assert.equal(sent.body.data.status, 'CANCELLED');
      assert.equal(carrier.calls, calls + 1);
    }
  );
});
