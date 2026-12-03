import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/shipment-drafts';

test('FEAT-SHP-01 Slice A2a draft version history over HTTP + PostgreSQL', async (t) => {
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

  // Every fixture belongs to shops created by this run; cleanup is scoped to them only.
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

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'History test', code: merchantId } });
    merchants.push(merchantId);
    const warehouse = async () => {
      const code = randomUUID();
      const data = { merchant_id: merchantId, name: 'Kho thử', code, contact_name: 'Fixture' };
      const fixture = { contact_phone: 'synthetic', address_line: 'Fixture', district: 'Fixture' };
      const row = await db.warehouse.create({
        data: { ...data, ...fixture, city: 'Fixture', address_json: {} },
      });
      return { id: row.id, code };
    };
    return { merchantId, w1: await warehouse(), w2: await warehouse() };
  }

  async function sourceOrder(merchant_id: string, warehouse_id: string) {
    const row = await db.order.create({
      data: {
        merchant_id,
        warehouse_id,
        source_type: 'manual',
        order_code: `SHP-${randomUUID()}`,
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
    const auth = `Bearer ${token}`;
    const http = () => request(app.getHttpServer());
    return {
      userId,
      versions: (path: string) => http().get(`${route}/${path}`).set('Authorization', auth),
      patch: (id: string, body: object) =>
        http().patch(`${route}/${id}`).set('Authorization', auth).send(body),
      post: (body: object) =>
        http()
          .post(route)
          .set('Authorization', auth)
          .set('Idempotency-Key', `h-${randomUUID()}`)
          .send(body),
    };
  }

  const A = await shop();
  const owner = await member(A.merchantId);
  const editor = await member(A.merchantId, 'OPS_CSKH', [A.w1.code]);
  const order = await sourceOrder(A.merchantId, A.w1.id);
  const created = await owner.post({ source_order_id: order }).expect(201);
  const draftId: string = created.body.data.id;
  await owner.patch(draftId, { version: 1, cod_vnd: 410000 }).expect(200);
  await editor.patch(draftId, { version: 2, note: 'Giao giờ hành chính' }).expect(200);

  await t.test('AC-SHP-01-08: versions come back newest first with actor and time', async () => {
    const res = await owner.versions(`${draftId}/versions`).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.deepEqual(
      res.body.data.map((v: Record<string, unknown>) => [
        v.version,
        v.cod_vnd,
        v.note,
        v.created_by,
      ]),
      [
        [3, 410000, 'Giao giờ hành chính', editor.userId],
        [2, 410000, null, owner.userId],
        [1, 300000, null, owner.userId],
      ]
    );
    for (const v of res.body.data) assert.ok(!Number.isNaN(Date.parse(v.created_at)));
    assert.deepEqual(res.body.meta, {
      correlation_id: res.body.meta.correlation_id,
      page: 1,
      page_size: 50,
      total: 3,
      current_version: 3,
    });
    const second = await owner.versions(`${draftId}/versions?page=2&page_size=1`).expect(200);
    assert.deepEqual(
      second.body.data.map((v: { version: number }) => v.version),
      [2]
    );
    const bad = await owner.versions(`${draftId}/versions?page=0&page_size=500`).expect(400);
    assert.deepEqual(
      bad.body.error.fields.map((f: { field: string }) => f.field),
      ['page', 'page_size']
    );
  });

  await t.test('AC-SHP-01-08: other shops, scopes and bad ids get one 404', async () => {
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const outsider = await member(A.merchantId, 'OPS_CSKH', [A.w2.code]);
    for (const res of [
      await ownerB.versions(`${draftId}/versions`),
      await outsider.versions(`${draftId}/versions`),
      await owner.versions('%FF/versions'),
      await owner.versions(`${randomUUID()}/versions`),
    ]) {
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
      assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    }
    await editor.versions(`${draftId}/versions`).expect(200);
  });

  await t.test('AC-SHP-01-08: session and permission are checked before paging', async () => {
    await request(app.getHttpServer()).get(`${route}/${draftId}/versions`).expect(401);
    await request(app.getHttpServer()).get(`${route}/%FF/versions`).expect(401);
    const warehouseRole = await member(A.merchantId, 'WAREHOUSE', ['*']);
    const denied = await warehouseRole.versions(`${draftId}/versions?page=0`).expect(403);
    assert.ok(denied.body.meta.correlation_id);
    const rows = await db.shipmentDraftVersion.count({ where: { draft_id: draftId } });
    assert.equal(rows, 3);
  });
});
