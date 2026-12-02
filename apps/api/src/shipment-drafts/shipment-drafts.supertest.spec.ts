import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/shipment-drafts';

test('FEAT-SHP-01 shipment drafts over HTTP + PostgreSQL', async (t) => {
  // The isolated gate injects DATABASE_URL. GitHub Actions copies .env.example without exporting it,
  // and that database belongs to the runner, so only there the .env.example URL is used.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
  // Config validation and PrismaService read the environment, so bind it before importing the app.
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
  const { ShipmentDraftsModule } = await import('./shipment-drafts.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [ShipmentDraftsModule] })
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
      await db.shipmentDraft.deleteMany({ where: { merchant_id } });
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
    return row.id;
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Draft test', code: merchantId } });
    merchants.push(merchantId);
    return { merchantId, w1: await warehouse(merchantId), w2: await warehouse(merchantId) };
  }

  async function sourceOrder(merchant_id: string, warehouse_id: string, legacy = false) {
    const row = await db.order.create({
      data: {
        merchant_id,
        warehouse_id,
        source_type: legacy ? 'pancake' : 'manual',
        order_code: `SHP-${randomUUID()}`,
        created_at: new Date(),
        cod_amount: 300000n,
        declared_weight_g: legacy ? 0 : 500,
        dimensions: legacy ? undefined : { length: 20, width: 15, height: 10 },
        item_value: 250000n,
        recipient_name: 'Fixture',
        recipient_phone: '0900000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        fee_payer: legacy ? null : 'RECIPIENT',
        note: legacy ? null : 'Gọi trước khi giao',
      },
    });
    return row.id;
  }

  async function member(
    merchantId: string,
    role: RoleEnum = 'OWNER',
    warehouse_scopes: string[] = []
  ) {
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'Test user',
        password_hash: randomUUID(),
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
    const http = () => request(app.getHttpServer());
    return {
      get: (id: string) => http().get(`${route}/${id}`).set('Authorization', auth),
      patch: (id: string, body: object) =>
        http().patch(`${route}/${id}`).set('Authorization', auth).send(body),
      post: (body: object, key?: string) => {
        const req = http().post(route).set('Authorization', auth);
        return (key ? req.set('Idempotency-Key', key) : req).send(body);
      },
      raw: (body: string) =>
        http()
          .post(route)
          .set('Authorization', auth)
          .set('Content-Type', 'application/json')
          .send(body),
    };
  }

  const key = () => `shp01-${randomUUID()}`;
  const A = await shop();
  const ownerA = await member(A.merchantId);
  const orderA = await sourceOrder(A.merchantId, A.w1);
  let draftId = '';

  await t.test('AC-SHP-01-01: a draft copies the order and reads back at version 1', async () => {
    const created = await ownerA.post({ source_order_id: orderA }, key()).expect(201);
    draftId = created.body.data.id;
    const read = await ownerA.get(draftId).expect(200);
    assert.equal(read.headers['cache-control'], 'private, no-store');
    assert.equal(read.headers.etag, undefined);
    assert.equal(read.body.meta.correlation_id, read.headers['x-correlation-id']);
    assert.deepEqual(read.body.data, created.body.data);
    const { id, created_at, updated_at, created_by, updated_by, ...content } = read.body.data;
    assert.ok(id && created_at && updated_at && created_by === updated_by);
    assert.deepEqual(content, {
      source_order_id: orderA,
      status: 'DRAFT',
      version: 1,
      weight_gram: 500,
      length_cm: 20,
      width_cm: 15,
      height_cm: 10,
      declared_value_vnd: 250000,
      cod_vnd: 300000,
      fee_payer: 'RECIPIENT',
      note: 'Gọi trước khi giao',
    });
  });

  await t.test('AC-SHP-01-02: one key names one draft; one open draft per order', async () => {
    const order = await sourceOrder(A.merchantId, A.w1);
    const k = key();
    const first = await ownerA.post({ source_order_id: order, cod_vnd: 0 }, k).expect(201);
    const again = await ownerA.post({ source_order_id: order, cod_vnd: 0 }, k).expect(201);
    assert.equal(again.body.data.id, first.body.data.id);
    assert.equal(await db.shipmentDraft.count({ where: { order_id: order } }), 1);
    const changed = await ownerA.post({ source_order_id: order, cod_vnd: 1 }, k).expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    const second = await ownerA.post({ source_order_id: order }, key()).expect(409);
    assert.equal(second.body.error.code, 'SHIPMENT_DRAFT_EXISTS');
    assert.equal(second.body.error.draft_id, first.body.data.id);
    const keyless = await ownerA.post({ source_order_id: order }).expect(400);
    assert.equal(keyless.body.error.fields[0].field, 'Idempotency-Key');
  });

  await t.test('AC-SHP-01-03: a stale version is refused and history is immutable', async () => {
    const saved = await ownerA.patch(draftId, { version: 1, cod_vnd: 450000 }).expect(200);
    assert.equal(saved.body.data.version, 2);
    assert.equal(saved.body.data.cod_vnd, 450000);
    const stale = await ownerA.patch(draftId, { version: 1, cod_vnd: 1 }).expect(409);
    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    assert.equal(stale.body.error.current_version, 2);
    const rows = await db.shipmentDraftVersion.findMany({
      where: { draft_id: draftId, merchant_id: A.merchantId },
      orderBy: { version: 'asc' },
    });
    assert.deepEqual(
      rows.map((r) => [r.version, Number(r.cod_vnd)]),
      [
        [1, 300000],
        [2, 450000],
      ]
    );
    await assert.rejects(
      db.shipmentDraftVersion.updateMany({ where: { id: rows[0].id }, data: { cod_vnd: 1n } })
    );
  });

  await t.test('AC-SHP-01-04: invalid input lists every field and stores nothing', async () => {
    const empty = await ownerA.patch(draftId, { version: 2 }).expect(400);
    assert.deepEqual(
      empty.body.error.fields.map((f: { field: string }) => f.field),
      ['body']
    );
    const legacy = await sourceOrder(A.merchantId, A.w1, true);
    const missing = await ownerA.post({ source_order_id: legacy }, key()).expect(400);
    const fields = missing.body.error.fields.map((f: { field: string }) => f.field).sort();
    assert.deepEqual(fields, ['fee_payer', 'weight_gram']);
    const bad = await ownerA
      .post({ source_order_id: legacy, cod_vnd: 1.5, length_cm: 3, extra: true }, key())
      .expect(400);
    assert.equal(bad.body.error.fields.length, 3);
    assert.equal(await db.shipmentDraft.count({ where: { order_id: legacy } }), 0);
    await ownerA
      .post({ source_order_id: legacy, weight_gram: 900, fee_payer: 'SHOP' }, key())
      .expect(201);
  });

  await t.test('AC-SHP-01-05: another shop reaches neither the order nor the draft', async () => {
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const probes = [
      () => ownerB.post({ source_order_id: orderA }, key()),
      () => ownerB.get(draftId),
      () => ownerB.patch(draftId, { version: 2, cod_vnd: 1 }),
    ];
    for (const probe of probes) {
      const res = await probe();
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
      assert.ok(res.body.meta.correlation_id);
    }
    const draft = await db.shipmentDraft.findFirstOrThrow({ where: { id: draftId } });
    assert.equal(draft.version, 2);
    assert.equal(await db.shipmentDraft.count({ where: { merchant_id: B.merchantId } }), 0);
  });

  await t.test(
    'AC-SHP-01-06: session, permission and warehouse scope gate every route',
    async () => {
      await request(app.getHttpServer()).get(`${route}/${draftId}`).expect(401);
      const warehouseRole = await member(A.merchantId, 'WAREHOUSE', ['*']);
      await warehouseRole.post({ source_order_id: orderA }, key()).expect(403);
      await warehouseRole.get(draftId).expect(403);
      const { code } = await db.warehouse.findFirstOrThrow({ where: { id: A.w2 } });
      const scoped = await member(A.merchantId, 'OPS_CSKH', [code]);
      await scoped.get(draftId).expect(404);
      await scoped.patch(draftId, { version: 2, cod_vnd: 1 }).expect(404);
      await scoped
        .post({ source_order_id: await sourceOrder(A.merchantId, A.w1) }, key())
        .expect(404);
      const inside = await scoped
        .post({ source_order_id: await sourceOrder(A.merchantId, A.w2) }, key())
        .expect(201);
      await scoped.patch(inside.body.data.id, { version: 1, note: null }).expect(200);
    }
  );

  await t.test('AC-SHP-01-07: malformed and oversized bodies keep the envelope', async () => {
    const malformed = await ownerA.raw('{"source_order_id":').expect(400);
    assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
    assert.ok(malformed.body.meta.correlation_id);
    const huge = await ownerA.raw(JSON.stringify({ note: 'x'.repeat(20_000) })).expect(413);
    assert.equal(huge.body.error.code, 'PAYLOAD_TOO_LARGE');
    assert.ok(huge.body.meta.correlation_id);
  });
});
