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

describe('FEAT-SRC-02 B3 stored ingestion history', () => {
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
        // Rows cascade from their batch; batches have no merchant foreign key, so they go first.
        await db.orderIngestionBatch.deleteMany({ where: { merchant_id } });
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
      history: (path = '') =>
        request(app.getHttpServer()).get(`${route}${path}`).set('Authorization', auth),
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

  type Stored = { outcome: string; order_id: string | null; error: Record<string, unknown> };

  it('AC-SRC-02-11: a processed batch is stored and read back with every row outcome', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    const first = await owner.ingest(batch(row(`${run}-H1`, order(warehouseId, 'H1')))).expect(200);
    const sent = await owner
      .ingest(
        batch(
          row(`${run}-H1`, order(warehouseId, 'H1')),
          row(`${run}-H2`, { ...order(warehouseId, 'H2'), expected_cod_vnd: 1.5 }),
          row(`${run}-H3`, order(warehouseId, 'H3'))
        )
      )
      .expect(200);
    const list = await owner.history().expect(200);
    assert.equal(list.headers['cache-control'], 'private, no-store');
    assert.equal(list.headers.etag, undefined);
    assert.deepEqual(
      list.body.data.map((b: { batch_id: string }) => b.batch_id),
      [sent.body.data.batch_id, first.body.data.batch_id]
    );
    assert.deepEqual(
      [list.body.data[0].row_count, list.body.data[0].created, list.body.data[0].replayed],
      [3, 1, 1]
    );
    assert.equal(list.body.meta.has_more, false);
    const paged = await owner.history('?page=2&page_size=1').expect(200);
    assert.equal(paged.body.data[0].batch_id, first.body.data.batch_id);
    const open = await owner.history(`/${sent.body.data.batch_id}`).expect(200);
    const rows: Stored[] = open.body.data.rows;
    assert.deepEqual(
      rows.map((r) => r.outcome),
      ['REPLAYED', 'REJECTED', 'CREATED']
    );
    assert.equal(rows[0].order_id, first.body.data.rows[0].order_id);
    assert.deepEqual(rows[1].error, {
      status: 400,
      code: 'VALIDATION_ERROR',
      fields: [{ field: 'orders[1].order.expected_cod_vnd', code: 'INVALID' }],
    });
    assert.equal(JSON.stringify(open.body).includes('0901234567'), false);
    // A request refused whole stores no batch.
    await owner.ingest({ source_system: 'MANUAL', orders: [] }).expect(400);
    assert.equal(await db.orderIngestionBatch.count({ where: { merchant_id: merchantId } }), 2);
  });

  it('AC-SRC-02-11: a scoped reader sees only their own batches; other shops never', async () => {
    const { merchantId, warehouseId } = await shop();
    const other = await shop();
    const owner = await member(merchantId);
    const scoped = await member(merchantId, 'WAREHOUSE', [warehouseId]);
    const stranger = await member(other.merchantId);
    const ownerBatch = await owner.ingest(batch(row(`${run}-O`, order(warehouseId, 'O'))));
    const scopedBatch = await scoped.ingest(batch(row(`${run}-W`, order(warehouseId, 'W'))));
    const seen = await scoped.history().expect(200);
    assert.deepEqual(
      seen.body.data.map((b: { batch_id: string }) => b.batch_id),
      [scopedBatch.body.data.batch_id]
    );
    await scoped.history(`/${ownerBatch.body.data.batch_id}`).expect(404);
    await scoped.history(`/${scopedBatch.body.data.batch_id}`).expect(200);
    const all = await owner.history().expect(200);
    assert.equal(all.body.data.length, 2);
    const foreign = await stranger.history(`/${ownerBatch.body.data.batch_id}`).expect(404);
    assert.equal(foreign.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.equal((await stranger.history().expect(200)).body.data.length, 0);
    await stranger.history('/not-a-uuid').expect(404);
  });

  it('AC-SRC-02-11: no session is 401 and a malformed query is 400 without its value', async () => {
    const { merchantId } = await shop();
    const anonymous = await request(app.getHttpServer()).get(route).expect(401);
    assert.ok(anonymous.body.meta.correlation_id);
    const owner = await member(merchantId);
    const bad = await owner.history('?page_size=51&phone=0901234567').expect(400);
    assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
    assert.equal(JSON.stringify(bad.body).includes('0901234567'), false);
  });
});
