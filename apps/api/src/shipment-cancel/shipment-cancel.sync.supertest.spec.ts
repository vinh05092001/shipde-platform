import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { CarrierCancelGateway } from './cancel-gateway';

/** A carrier that confirms every cancel, so each cancel reaches the source sync (D15). */
const fakeGateway: CarrierCancelGateway = {
  supportsCancel: () => true,
  supportsLookup: () => true,
  cancel: () => Promise.resolve({ kind: 'SUCCEEDED' }),
  lookup: () => Promise.resolve({ kind: 'ACTIVE' }),
};

test('FEAT-SHP-06 A2 source order sync over HTTP + PostgreSQL', async (t) => {
  // Same database rule as shipment-cancel.supertest.spec.ts: the isolated gate injects DATABASE_URL.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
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
  const { OrdersModule } = await import('../orders/orders.module');
  const { CARRIER_CANCEL_GATEWAY } = await import('./cancel-gateway');
  const { ShipmentCancelModule } = await import('./shipment-cancel.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [ShipmentCancelModule, OrdersModule] })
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

  const merchantId = randomUUID();
  const syncRows = () =>
    db.outboxEvent.findMany({
      where: { idempotency_key: { startsWith: `shp06:source-sync:${merchantId}:` } },
    });
  t.after(async () => {
    try {
      const merchant_id = merchantId;
      await db.outboxEvent.deleteMany({
        where: { idempotency_key: { startsWith: `shp06:source-sync:${merchantId}:` } },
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

  await db.merchant.create({ data: { id: merchantId, name: 'Sync test', code: merchantId } });
  const warehouse = await db.warehouse.create({
    data: {
      merchant_id: merchantId,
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
  const order = (source_type = 'manual') =>
    db.order.create({
      data: {
        merchant_id: merchantId,
        source_type,
        order_code: `SHP06A2-${randomUUID()}`,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        created_at: new Date(),
        warehouse_id: warehouse.id,
      },
    });
  const shipment = async (o: { id: string; order_code: string }) =>
    (
      await db.shipment.create({
        data: {
          merchant_id: merchantId,
          order_id: o.id,
          order_code: o.order_code,
          carrier_code: 'GHN',
          carrier_account_id: account.id,
          tracking_code: `TRK${randomUUID().replaceAll('-', '').toUpperCase()}`,
          warehouse_id: warehouse.id,
          current_status: 'PICKING',
        },
      })
    ).id;

  const [userId, sessionId] = [randomUUID(), randomUUID()];
  await db.user.create({
    data: {
      id: userId,
      merchant_id: merchantId,
      role: 'OWNER',
      status: 'active',
      full_name: 'Test user',
      password_hash: randomUUID(),
    },
  });
  const { token } = signAccessToken(
    { sub: userId, sid: sessionId, mid: merchantId, role: 'OWNER', st: 'ACTIVE' },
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
  const cancel = (id: string) =>
    request(app.getHttpServer())
      .post(`/api/v1/shipments/${id}/cancel`)
      .set('Authorization', auth)
      .set('Idempotency-Key', `shp06a2-${randomUUID()}`)
      .type('application/json')
      .send({ confirm: true, reason_code: 'CUSTOMER_REQUEST' });
  const readOrder = async (id: string) =>
    (await request(app.getHttpServer()).get(`/api/v1/orders/${id}`).set('Authorization', auth)).body
      .data;

  await t.test(
    'AC-SHP-06-07: a confirmed cancel shows on the source order, one event',
    async () => {
      const o = await order();
      assert.equal((await readOrder(o.id)).shipping_status, null);
      const id = await shipment(o);
      const res = await cancel(id).expect(200);
      assert.equal(res.body.data.status, 'CANCELLED');
      const view = await readOrder(o.id);
      assert.equal(view.shipping_status, 'CANCELLED');
      assert.ok(typeof view.shipping_status_at === 'string');
      const rows = await syncRows();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].event_type, 'SOURCE_ORDER_SHIPPING_STATUS');
      assert.equal(rows[0].status, 'PENDING');
      assert.deepEqual(
        [(rows[0].payload as { order_id: string }).order_id, rows[0].idempotency_key],
        [o.id, `shp06:source-sync:${merchantId}:${id}`]
      );
      // A repeat of the cancel is refused and writes no second event.
      assert.equal((await cancel(id).expect(409)).body.error.code, 'SHIPMENT_ALREADY_CANCELLED');
      assert.equal((await syncRows()).length, 1);
    }
  );

  await t.test('AC-SHP-06-07: an order with another live shipment is not cancelled', async () => {
    const o = await order('pancake');
    const [first, second] = [await shipment(o), await shipment(o)];
    const before = (await syncRows()).length;
    await cancel(first).expect(200);
    assert.equal((await readOrder(o.id)).shipping_status, null);
    assert.equal((await syncRows()).length, before);
    // Cancelling the last live shipment syncs the order, once.
    await cancel(second).expect(200);
    assert.equal((await readOrder(o.id)).shipping_status, 'CANCELLED');
    const rows = (await syncRows()).filter(
      (r) => (r.payload as { order_id: string }).order_id === o.id
    );
    assert.equal(rows.length, 1);
    assert.equal((rows[0].payload as { source_system: string }).source_system, 'PANCAKE');
  });
});
