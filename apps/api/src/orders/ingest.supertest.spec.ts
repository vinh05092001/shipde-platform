import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';

/** CI copies .env.example without exporting DATABASE_URL; that database is the runner's own. */
const CI_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public';

describe('FEAT-SRC-02 order ingestion', () => {
  let db: PrismaService;
  let app: INestApplication;
  const merchants: string[] = [];
  const route = '/api/v1/orders/ingestions';
  const signingKey = randomUUID();
  const saved = { url: process.env.DATABASE_URL, secret: process.env.AUTH_TOKEN_SECRET };
  let sign: typeof import('../auth/token.util').signAccessToken;

  before(async () => {
    const injected = process.env.DATABASE_URL?.trim();
    const url = injected || (process.env.GITHUB_ACTIONS === 'true' ? CI_DATABASE_URL : undefined);
    assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
    // Bound before the app modules load, so every client they build reads this database.
    process.env.DATABASE_URL = url;
    process.env.AUTH_TOKEN_SECRET = signingKey;
    const { APP_CONFIG } = await import('../config.token');
    const { PrismaService: Prisma } = await import('../prisma/prisma.service');
    const { RbacService } = await import('../rbac/rbac.service');
    const { OrdersModule } = await import('./orders.module');
    sign = (await import('../auth/token.util')).signAccessToken;
    db = new Prisma({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [OrdersModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({})
      .overrideProvider(Prisma)
      .useValue(db)
      .compile();
    app = module.createNestApplication();
    await app.init();
    await app.get(RbacService).seedPromise;
  });

  after(async () => {
    try {
      if (merchants.length) {
        const merchant_id = { in: merchants };
        await db.order.deleteMany({ where: { merchant_id } });
        await db.warehouse.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app?.close();
      process.env.DATABASE_URL = saved.url;
      process.env.AUTH_TOKEN_SECRET = saved.secret;
      if (saved.url === undefined) delete process.env.DATABASE_URL;
      if (saved.secret === undefined) delete process.env.AUTH_TOKEN_SECRET;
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
    await db.merchant.create({ data: { id: merchantId, name: 'Ingest test', code: merchantId } });
    merchants.push(merchantId);
    return { merchantId, warehouseId: await warehouse(merchantId) };
  }

  async function member(merchantId: string, role: RoleEnum = 'OWNER', scopes: string[] = []) {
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
        warehouse_scopes: scopes,
      },
    });
    const claims = { sub: userId, sid: sessionId, mid: merchantId, role, st: 'ACTIVE' as const };
    const { token } = sign(claims, signingKey, 300);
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
      // Built only when awaited, so each request starts when its test reaches it.
      ingest: (body: object) =>
        request(app.getHttpServer()).post(route).set('Authorization', auth).send(body),
      get: (id: string) =>
        request(app.getHttpServer()).get(`/api/v1/orders/${id}`).set('Authorization', auth),
    };
  }

  const run = randomUUID().slice(0, 8);
  const order = (warehouse_id: string, code: string, cod = 300000) => ({
    source_order_code: `${run}-${code}`,
    warehouse_id,
    recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
    address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
    items: [{ name: 'Áo thun', sku: 'AT-01', quantity: 2 }],
    parcels: [{ weight_gram: 500, declared_value_vnd: 250000 }],
    expected_cod_vnd: cod,
    fee_payer: 'RECIPIENT',
  });
  const batch = (...orders: object[]) => ({ source_system: 'PANCAKE', orders });
  const row = (external_order_id: string, body: object) => ({ external_order_id, order: body });
  const outcomes = (res: request.Response) =>
    res.body.data.rows.map((r: { outcome: string; error: { code: string } | null }) =>
      r.error ? r.error.code : r.outcome
    );

  it('AC-SRC-02-01: a batch creates its valid orders with lineage and reports every row', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    const res = await owner
      .ingest(
        batch(
          row(`${run}-1`, order(warehouseId, 'A')),
          row(`${run}-2`, { ...order(warehouseId, 'B'), expected_cod_vnd: 1.5 }),
          row(`${run}-3`, order(warehouseId, 'C'))
        )
      )
      .expect(200);
    assert.ok(res.body.meta.correlation_id);
    assert.deepEqual(outcomes(res), ['CREATED', 'VALIDATION_ERROR', 'CREATED']);
    const { batch_id, rows } = res.body.data;
    assert.deepEqual([res.body.data.created, res.body.data.rejected], [2, 1]);
    assert.equal(rows[1].error.fields[0].field, 'orders[1].order.expected_cod_vnd');
    const lineage = await db.orderIngestion.findUniqueOrThrow({
      where: { order_id_merchant_id: { order_id: rows[0].order_id, merchant_id: merchantId } },
    });
    assert.deepEqual(
      [lineage.source_system, lineage.external_order_id, lineage.batch_id, lineage.row_no],
      ['PANCAKE', `${run}-1`, batch_id, 1]
    );
    assert.match(lineage.payload_hash, /^[0-9a-f]{64}$/);
    assert.equal(lineage.ingested_by, owner.userId);
    const read = await owner.get(rows[0].order_id).expect(200);
    assert.equal(read.body.data.source_system, 'PANCAKE');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { merchant_id: merchantId, action: 'ORDER_INGEST', entity_id: batch_id },
    });
    const trail = JSON.stringify(audit);
    assert.equal(trail.includes('0901234567') || trail.includes('Lê Lợi'), false);
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 2);
  });

  it('AC-SRC-02-02: replays return the same order; a changed payload conflicts', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    const body = batch(row(`${run}-R`, order(warehouseId, 'R')));
    const [first, second] = await Promise.all([owner.ingest(body), owner.ingest(body)]);
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.deepEqual([...outcomes(first), ...outcomes(second)].sort(), ['CREATED', 'REPLAYED']);
    assert.equal(first.body.data.rows[0].order_id, second.body.data.rows[0].order_id);
    const changed = await owner
      .ingest(batch(row(`${run}-R`, order(warehouseId, 'R', 1))))
      .expect(200);
    assert.deepEqual(outcomes(changed), ['IDEMPOTENCY_CONFLICT']);
    assert.equal(changed.body.data.rows[0].error.status, 409);
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 1);
    assert.equal(await db.orderIngestion.count({ where: { merchant_id: merchantId } }), 1);
  });

  it('AC-SRC-02-04: another shop cannot use a foreign warehouse and has its own id space', async () => {
    const mine = await shop();
    const other = await shop();
    const owner = await member(mine.merchantId);
    const stranger = await member(other.merchantId);
    const created = await owner.ingest(batch(row(`${run}-X`, order(mine.warehouseId, 'X'))));
    assert.deepEqual(outcomes(created), ['CREATED']);
    const foreign = await stranger
      .ingest(batch(row(`${run}-Y`, order(mine.warehouseId, 'Y'))))
      .expect(200);
    assert.equal(foreign.body.data.rows[0].error.fields[0].field, 'orders[0].order.warehouse_id');
    // The same external id in another shop is that shop's own order, never a replay of shop A's.
    const own = await stranger
      .ingest(batch(row(`${run}-X`, order(other.warehouseId, 'X'))))
      .expect(200);
    assert.deepEqual(outcomes(own), ['CREATED']);
    assert.notEqual(own.body.data.rows[0].order_id, created.body.data.rows[0].order_id);
    await stranger.get(created.body.data.rows[0].order_id).expect(404);
    assert.equal(await db.order.count({ where: { merchant_id: other.merchantId } }), 1);
  });

  it('AC-SRC-02-05: session, permission and warehouse scope gate the batch', async () => {
    const { merchantId, warehouseId } = await shop();
    const otherWarehouse = await warehouse(merchantId);
    const body = batch(row(`${run}-S`, order(otherWarehouse, 'S')));
    const anonymous = await request(app.getHttpServer()).post(route).send(body).expect(401);
    assert.ok(anonymous.body.meta.correlation_id);
    const accountant = await member(merchantId, 'ACCOUNTANT', [warehouseId]);
    const refused = await accountant.ingest(body).expect(403);
    assert.ok(refused.body.meta.correlation_id);
    const scoped = await member(merchantId, 'WAREHOUSE', [warehouseId]);
    const outside = await scoped.ingest(body).expect(200);
    assert.deepEqual(outcomes(outside), ['SCOPE_FORBIDDEN']);
    const empty = await member(merchantId, 'WAREHOUSE', []);
    const none = await empty.ingest(batch(row(`${run}-E`, order(warehouseId, 'E')))).expect(200);
    assert.deepEqual(outcomes(none), ['SCOPE_FORBIDDEN']);
    const envelope = await scoped.ingest({ source_system: 'MANUAL', orders: [] }).expect(400);
    assert.equal(envelope.body.error.code, 'VALIDATION_ERROR');
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 0);
  });
});
