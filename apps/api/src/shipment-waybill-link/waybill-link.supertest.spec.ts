import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/shipment-drafts';

test('FEAT-SHP-04 waybill link over HTTP + PostgreSQL', async (t) => {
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
    parsed.protocol.startsWith('postgres') && parsed.hostname && parsed.pathname.length > 1,
    'DATABASE_URL must name a PostgreSQL host and database'
  );
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  t.after(() => {
    for (const [name, value] of [
      ['DATABASE_URL', inherited.url],
      ['AUTH_TOKEN_SECRET', inherited.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { ShipmentDraftsModule } = await import('../shipment-drafts/shipment-drafts.module');
  const { WaybillLinkModule } = await import('./waybill-link.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({
    imports: [ShipmentDraftsModule, WaybillLinkModule],
  })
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
      await db.auditLog.deleteMany({ where: { merchant_id } });
      await db.shipmentWaybillLink.deleteMany({ where: { merchant_id } });
      await db.shipment.deleteMany({ where: { merchant_id } });
      await db.shipmentDraft.deleteMany({ where: { merchant_id } });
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
    await db.merchant.create({ data: { id: merchantId, name: 'Link test', code: merchantId } });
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
        label: `GHN ${randomUUID()}`,
        encrypted_credentials: 'synthetic',
      },
    });
    return { merchantId, w1: warehouse.id, account: account.id };
  }

  async function sourceOrder(merchant_id: string, warehouse_id: string) {
    const row = await db.order.create({
      data: {
        merchant_id,
        warehouse_id,
        source_type: 'manual',
        order_code: `SHP04-${randomUUID()}`,
        created_at: new Date(),
        cod_amount: 300000n,
        declared_weight_g: 500,
        item_value: 250000n,
        recipient_name: 'Fixture',
        recipient_phone: '0900000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        fee_payer: 'RECIPIENT',
      },
    });
    return row.id;
  }

  async function member(merchantId: string, role: RoleEnum = 'OWNER') {
    const [userId, sessionId] = [randomUUID(), randomUUID()];
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'Test user',
        password_hash: randomUUID(),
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
    const http = () => request(app.getHttpServer());
    return {
      userId,
      draft: (order: string) =>
        http()
          .post(route)
          .set('Authorization', auth)
          .set('Idempotency-Key', `shp04-${randomUUID()}`)
          .send({ source_order_id: order }),
      get: (id: string) => http().get(`${route}/${id}`).set('Authorization', auth),
      // A string body is sent as raw JSON text, so repeated keys reach the parser unchanged.
      link: (id: string, body: object | string) =>
        http()
          .post(`${route}/${id}/waybill-link`)
          .set('Authorization', auth)
          .type('application/json')
          .send(body),
    };
  }

  const A = await shop();
  const ownerA = await member(A.merchantId);
  const waybill = `ghn${randomUUID().slice(0, 8)}`;
  const body = (draftVersion = 1) => ({
    version: draftVersion,
    carrier_account_id: A.account,
    waybill_code: waybill,
    source: 'CARRIER_PORTAL',
  });
  const orderA = await sourceOrder(A.merchantId, A.w1);
  const draftA = (await ownerA.draft(orderA).expect(201)).body.data.id as string;

  await t.test(
    'AC-SHP-04-01: the link records the shipment, closes the draft and audits',
    async () => {
      const res = await ownerA.link(draftA, body()).expect(201);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.equal(res.headers.etag, undefined);
      assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
      assert.equal(res.body.data.waybill_code, waybill.toUpperCase());
      assert.equal(res.body.data.status, 'CREATED');
      const shipment = await db.shipment.findFirstOrThrow({
        where: { id: res.body.data.shipment_id, merchant_id: A.merchantId },
      });
      assert.equal(shipment.tracking_code, waybill.toUpperCase());
      assert.equal(shipment.order_id, orderA);
      assert.equal(shipment.carrier_account_id, A.account);
      assert.equal(shipment.cod_amount, 300000n);
      assert.equal((await ownerA.get(draftA).expect(200)).body.data.status, 'CREATED');
      const audits = await db.auditLog.findMany({
        where: { merchant_id: A.merchantId, action: 'SHIPMENT_WAYBILL_LINK' },
      });
      assert.equal(audits.length, 1);
      assert.equal(audits[0].user_id, ownerA.userId);
      assert.equal(audits[0].entity_id, shipment.id);
    }
  );

  await t.test(
    'AC-SHP-04-02: a repeat replays; other links and stale versions conflict',
    async () => {
      const again = await ownerA.link(draftA, body()).expect(200);
      assert.equal(await db.shipmentWaybillLink.count({ where: { draft_id: draftA } }), 1);
      assert.equal(again.body.data.draft_id, draftA);
      const other = await ownerA.link(draftA, { ...body(), waybill_code: 'GHN-OTHER' }).expect(409);
      assert.equal(other.body.error.code, 'SHIPMENT_ALREADY_LINKED');
      const order = await sourceOrder(A.merchantId, A.w1);
      const draft = (await ownerA.draft(order).expect(201)).body.data.id as string;
      const stale = await ownerA.link(draft, { ...body(5), waybill_code: 'GHN-NEW' }).expect(409);
      assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
      assert.equal(stale.body.error.current_version, 1);
      const reused = await ownerA.link(draft, body()).expect(409);
      assert.equal(reused.body.error.code, 'WAYBILL_ALREADY_LINKED');
      // A linked draft still holds its order: no second draft, no edit.
      assert.equal(
        (await ownerA.draft(orderA).expect(409)).body.error.code,
        'SHIPMENT_DRAFT_EXISTS'
      );
    }
  );

  await t.test(
    'AC-SHP-04-03: invalid bodies list fields; repeated keys and %FF keep the envelope',
    async () => {
      const order = await sourceOrder(A.merchantId, A.w1);
      const draft = (await ownerA.draft(order).expect(201)).body.data.id as string;
      const bad = await ownerA
        .link(draft, { version: 0, carrier_account_id: 'x', waybill_code: 'A B', source: 'API' })
        .expect(400);
      assert.equal(bad.body.error.fields.length, 4);
      const dup = await ownerA
        .link(
          draft,
          `{"version":1,"waybill_code":"A1","waybill_code":"B2","carrier_account_id":"${A.account}","source":"MANUAL"}`
        )
        .expect(400);
      assert.equal(dup.body.error.fields[0].code, 'DUPLICATE_KEY');
      const odd = await ownerA.link('%FF', body()).expect(404);
      assert.equal(odd.body.error.code, 'RESOURCE_NOT_FOUND');
      assert.ok(odd.body.meta.correlation_id);
      assert.equal(await db.shipmentWaybillLink.count({ where: { draft_id: draft } }), 0);
    }
  );

  await t.test('AC-SHP-04-04: another shop reaches neither the draft nor the account', async () => {
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const foreign = await ownerB.link(draftA, { ...body(), carrier_account_id: B.account });
    assert.equal(foreign.status, 404);
    assert.equal(foreign.body.error.code, 'RESOURCE_NOT_FOUND');
    const orderB = await sourceOrder(B.merchantId, B.w1);
    const draftB = (await ownerB.draft(orderB).expect(201)).body.data.id as string;
    const account = await ownerB.link(draftB, { ...body(), waybill_code: 'GHN-B1' }).expect(400);
    assert.equal(account.body.error.fields[0].code, 'ACCOUNT_NOT_USABLE');
    assert.equal(await db.shipment.count({ where: { merchant_id: B.merchantId } }), 0);
  });

  await t.test('AC-SHP-04-05: session and permission gate the route', async () => {
    await request(app.getHttpServer())
      .post(`${route}/${draftA}/waybill-link`)
      .send(body())
      .expect(401);
    const warehouseRole = await member(A.merchantId, 'WAREHOUSE');
    await warehouseRole.link(draftA, body()).expect(403);
  });
});
