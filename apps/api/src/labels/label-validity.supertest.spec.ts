import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { CarrierCancelGateway } from '../shipment-cancel/cancel-gateway';

/** The carrier confirms every cancel when wired; unwired is the production default. */
const carrier = { wired: true };
const fakeGateway: CarrierCancelGateway = {
  supportsCancel: () => carrier.wired,
  supportsLookup: () => carrier.wired,
  cancel: () => Promise.resolve({ kind: 'SUCCEEDED' }),
  lookup: () => Promise.resolve({ kind: 'ACTIVE' }),
};

test('FEAT-LBL-03 label invalidation over HTTP + PostgreSQL', async (t) => {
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
  const { CARRIER_CANCEL_GATEWAY } = await import('../shipment-cancel/cancel-gateway');
  const { ShipmentCancelModule } = await import('../shipment-cancel/shipment-cancel.module');
  const { applyBodyParsers } = await import('../body-parsers');
  const { readLabelValidity, voidLabel } = await import('./label-validity');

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
    await db.merchant.create({ data: { id: merchantId, name: 'Label test', code: merchantId } });
    merchants.push(merchantId);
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
    const userId = randomUUID();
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
    return { merchantId, warehouse: warehouse.id, account: account.id, userId };
  }
  type Shop = Awaited<ReturnType<typeof shop>>;

  const waybillCode = () => `TRK${randomUUID().replaceAll('-', '').toUpperCase()}`;
  async function shipment(s: Shop) {
    const order = await db.order.create({
      data: {
        merchant_id: s.merchantId,
        order_code: `LBL03-${randomUUID()}`,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        created_at: new Date(),
        warehouse_id: s.warehouse,
      },
    });
    const row = await db.shipment.create({
      data: {
        merchant_id: s.merchantId,
        order_id: order.id,
        order_code: order.order_code,
        carrier_code: 'GHN',
        carrier_account_id: s.account,
        tracking_code: waybillCode(),
        warehouse_id: s.warehouse,
        current_status: 'PICKING',
      },
    });
    return row;
  }

  async function cancel(s: Shop, id: string) {
    const sessionId = randomUUID();
    const { token } = signAccessToken(
      { sub: s.userId, sid: sessionId, mid: s.merchantId, role: 'OWNER', st: 'ACTIVE' },
      signingKey,
      300
    );
    await db.deviceSession.create({
      data: {
        id: sessionId,
        merchant_id: s.merchantId,
        user_id: s.userId,
        device_id: randomUUID(),
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    return request(app.getHttpServer())
      .post(`/api/v1/shipments/${id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `lbl03-${randomUUID()}`)
      .type('application/json')
      .send({ confirm: true, reason_code: 'CUSTOMER_REQUEST' });
  }

  const validity = (merchantId: string, id: string) =>
    db.$transaction((tx) => readLabelValidity(tx, merchantId, id));
  const A = await shop();

  await t.test('AC-LBL-03-03: a confirmed cancel voids the waybill once', async () => {
    carrier.wired = true;
    const s = await shipment(A);
    assert.deepEqual(await validity(A.merchantId, s.id), {
      label_status: 'VALID',
      void_reason: null,
    });
    const res = await cancel(A, s.id);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'CANCELLED');
    const voids = await db.shipmentLabelVoid.findMany({ where: { shipment_id: s.id } });
    assert.deepEqual(
      voids.map((v) => [v.merchant_id, v.carrier_code, v.tracking_code, v.reason, v.voided_by]),
      [[A.merchantId, 'GHN', s.tracking_code, 'SHIPMENT_CANCELLED', A.userId]]
    );
    assert.deepEqual(await validity(A.merchantId, s.id), {
      label_status: 'VOID',
      void_reason: 'SHIPMENT_CANCELLED',
    });
    assert.equal((await cancel(A, s.id)).status, 409);
    const audit = await db.auditLog.findMany({
      where: { merchant_id: A.merchantId, entity_id: s.id, action: 'SHIPMENT_LABEL_VOIDED' },
    });
    assert.equal(audit.length, 1);
    assert.ok(!JSON.stringify(audit[0].new_value).includes(s.tracking_code));
  });

  await t.test('AC-LBL-03-04: a cancel the carrier never confirmed leaves the label', async () => {
    carrier.wired = false;
    const s = await shipment(A);
    const res = await cancel(A, s.id);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'MANUAL_REQUIRED');
    assert.equal(await db.shipmentLabelVoid.count({ where: { shipment_id: s.id } }), 0);
    assert.equal((await validity(A.merchantId, s.id))?.label_status, 'VALID');
  });

  await t.test(
    'AC-LBL-03-05: a switch voids only the old waybill; tenants stay apart',
    async () => {
      const s = await shipment(A);
      const input = {
        merchant_id: A.merchantId,
        shipment_id: s.id,
        reason: 'CARRIER_SWITCHED' as const,
        user_id: A.userId,
        correlation_id: randomUUID(),
      };
      assert.equal(await db.$transaction((tx) => voidLabel(tx, input)), true);
      assert.equal(await db.$transaction((tx) => voidLabel(tx, input)), false);
      assert.deepEqual(await validity(A.merchantId, s.id), {
        label_status: 'VOID',
        void_reason: 'CARRIER_SWITCHED',
      });
      // The shipment moves to its new waybill: the new label is valid.
      await db.shipment.update({ where: { id: s.id }, data: { tracking_code: waybillCode() } });
      assert.equal((await validity(A.merchantId, s.id))?.label_status, 'VALID');
      // Another shop reads nothing and voids nothing.
      const B = await shop();
      assert.equal(await validity(B.merchantId, s.id), null);
      assert.equal(await validity(B.merchantId, '%FF'), null);
      const foreign = { ...input, merchant_id: B.merchantId, user_id: B.userId };
      assert.equal(await db.$transaction((tx) => voidLabel(tx, foreign)), false);
      assert.equal(await db.shipmentLabelVoid.count({ where: { merchant_id: B.merchantId } }), 0);
    }
  );
});
