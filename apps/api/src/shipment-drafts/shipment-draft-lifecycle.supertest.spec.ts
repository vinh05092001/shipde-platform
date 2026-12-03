import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/shipment-drafts';

test('FEAT-SHP-01 Slice A2b discard and per-order draft list over HTTP + PostgreSQL', async (t) => {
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
    await db.merchant.create({ data: { id: merchantId, name: 'Discard test', code: merchantId } });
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
      auth,
      get: (path: string) => http().get(`${route}${path}`).set('Authorization', auth),
      discard: (id: string, body: object) =>
        http().post(`${route}/${id}/discard`).set('Authorization', auth).send(body),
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

  await t.test('AC-SHP-01-08: a discarded draft is final and frees its order', async () => {
    const stale = await editor.discard(draftId, { version: 1 }).expect(409);
    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    assert.equal(stale.body.error.current_version, 2);
    const done = await editor.discard(draftId, { version: 2 }).expect(200);
    assert.equal(done.headers['cache-control'], 'private, no-store');
    assert.equal(done.body.meta.correlation_id, done.headers['x-correlation-id']);
    assert.deepEqual([done.body.data.status, done.body.data.version], ['DISCARDED', 2]);
    assert.equal(done.body.data.updated_by, editor.userId);
    // A retry answers the same discarded draft; only one audit row exists and it names no content.
    await editor.discard(draftId, { version: 2 }).expect(200);
    const audits = await db.auditLog.findMany({
      where: { merchant_id: A.merchantId, entity_id: draftId, action: 'SHIPMENT_DRAFT_DISCARD' },
    });
    assert.equal(audits.length, 1);
    assert.deepEqual(Object.keys(audits[0].new_value as object).sort(), [
      'correlation_id',
      'source_order_id',
      'version',
    ]);
    const edit = await owner.patch(draftId, { version: 2, cod_vnd: 1 }).expect(409);
    assert.equal(edit.body.error.code, 'SHIPMENT_NOT_EDITABLE');
    await owner.get(`/${draftId}/versions`).expect(200);
    const next = await owner.post({ source_order_id: order }).expect(201);
    assert.notEqual(next.body.data.id, draftId);
    assert.equal(next.body.data.status, 'DRAFT');
  });

  await t.test('AC-SHP-01-08: the order lists its drafts newest first', async () => {
    const res = await editor.get(`?source_order_id=${order.toUpperCase()}`).expect(200);
    assert.equal(res.headers.etag, undefined);
    assert.deepEqual(
      res.body.data.map((d: Record<string, unknown>) => [d.status, d.version, d.cod_vnd]),
      [
        ['DRAFT', 1, 300000],
        ['DISCARDED', 2, 410000],
      ]
    );
    assert.deepEqual(res.body.meta, {
      correlation_id: res.body.meta.correlation_id,
      page: 1,
      page_size: 50,
      total: 2,
    });
    const second = await owner.get(`?source_order_id=${order}&page=2&page_size=1`).expect(200);
    assert.deepEqual(
      second.body.data.map((d: { id: string }) => d.id),
      [draftId]
    );
    const bad = await owner.get('?page=0').expect(400);
    assert.deepEqual(
      bad.body.error.fields.map((f: { field: string }) => f.field),
      ['source_order_id', 'page']
    );
  });

  await t.test('AC-SHP-01-08: other shops, scopes and bad ids get one 404', async () => {
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const outsider = await member(A.merchantId, 'OPS_CSKH', [A.w2.code]);
    const fresh = await sourceOrder(A.merchantId, A.w1.id);
    const target = (await owner.post({ source_order_id: fresh }).expect(201)).body.data.id;
    for (const res of [
      await ownerB.discard(target, { version: 1 }),
      await outsider.discard(target, { version: 1 }),
      await owner.discard('%FF', { version: 1 }),
      await owner.discard(randomUUID(), { version: 1 }),
      await ownerB.get(`?source_order_id=${fresh}`),
      await outsider.get(`?source_order_id=${fresh}`),
      await owner.get(`?source_order_id=${randomUUID()}`),
    ]) {
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
      assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    }
    const kept = await db.shipmentDraft.findUniqueOrThrow({ where: { id: target } });
    assert.equal(kept.status, 'DRAFT');
  });

  await t.test('AC-SHP-01-08: session and permission are checked before the input', async () => {
    const http = () => request(app.getHttpServer());
    await http().get(`${route}?source_order_id=${order}`).expect(401);
    await http().post(`${route}/${draftId}/discard`).send({ version: 2 }).expect(401);
    const warehouseRole = await member(A.merchantId, 'WAREHOUSE', ['*']);
    const denied = await warehouseRole.get('?page=0').expect(403);
    assert.ok(denied.body.meta.correlation_id);
    await warehouseRole.discard(draftId, { bad: true }).expect(403);
    // D12(a): a malformed body is judged after the permission, so this caller still gets 403.
    const rawDiscard = (authorization: string) =>
      http()
        .post(`${route}/${draftId}/discard`)
        .set('Authorization', authorization)
        .set('Content-Type', 'application/json')
        .send('{"version":');
    const hidden = await rawDiscard(warehouseRole.auth).expect(403);
    assert.notEqual(hidden.body.error.code, 'VALIDATION_ERROR');
    const broken = await rawDiscard(owner.auth).expect(400);
    assert.deepEqual(
      [broken.body.error.code, broken.body.error.fields[0].code],
      ['VALIDATION_ERROR', 'INVALID_JSON']
    );
    assert.equal(broken.body.meta.correlation_id, broken.headers['x-correlation-id']);
    const malformed = await owner.discard(draftId, { version: 2, extra: 1 }).expect(400);
    assert.deepEqual(
      malformed.body.error.fields.map((f: { field: string }) => f.field),
      ['extra']
    );
  });
});
