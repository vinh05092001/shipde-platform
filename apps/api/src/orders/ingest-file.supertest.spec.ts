import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma as Sql, type RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';

/** CI copies .env.example without exporting DATABASE_URL; that database is the runner's own. */
const CI_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public';

describe('FEAT-SRC-02 A3 order file ingestion', () => {
  let db: PrismaService;
  let app: INestApplication;
  const merchants: string[] = [];
  const route = '/api/v1/orders/ingestions';
  const fileRoute = `${route}/files`;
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
        await db.orderIngestionBatch.deleteMany({ where: { merchant_id } });
        await db.order.deleteMany({ where: { merchant_id } });
        // Raw files are deleted only through the approved purge flag (FEAT-IMP-01 D8).
        await db.$transaction(async (tx) => {
          await tx.$queryRaw(Sql.raw(`SELECT set_config('shipde.raw_import_purge', 'on', true)`));
          await tx.rawSourceFile.deleteMany({ where: { merchant_id } });
        });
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
      ingestFile: (body: object) =>
        request(app.getHttpServer()).post(fileRoute).set('Authorization', auth).send(body),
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
  const fileRow = (source_row: number, id: string, body: object) => ({
    source_row,
    external_order_id: `${run}-${id}`,
    order: body,
  });
  const outcomes = (res: request.Response) =>
    res.body.data.rows.map((r: { outcome: string; error: { code: string } | null }) =>
      r.error ? r.error.code : r.outcome
    );

  /** A stored raw file row; the route reads only its id, type and checksum, never its bytes. */
  async function rawFile(
    merchant_id: string,
    uploaded_by_user_id: string,
    source_type = 'SOURCE_ORDER'
  ) {
    const sha256 = createHash('sha256').update(randomUUID()).digest('hex');
    const row = await db.rawSourceFile.create({
      data: {
        merchant_id,
        source_type,
        file_name: 'orders.csv',
        content_type: 'text/csv',
        size_bytes: 10,
        sha256,
        storage_path: `raw-imports/${merchant_id}/${source_type}/${sha256}.csv`,
        uploaded_by_user_id,
      },
    });
    return { id: row.id, sha256 };
  }

  it('AC-SRC-02-07: file rows create orders whose lineage names the file, its checksum and the row', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    const file = await rawFile(merchantId, owner.userId);
    const body = {
      source_system: 'PANCAKE',
      raw_import_id: file.id,
      orders: [
        fileRow(2, 'F1', order(warehouseId, 'F1')),
        fileRow(3, 'F2', order(warehouseId, 'F2')),
      ],
    };
    const res = await owner.ingestFile(body).expect(200);
    assert.deepEqual(outcomes(res), ['CREATED', 'CREATED']);
    assert.equal(res.body.data.raw_import_id, file.id);
    const history = await db.orderIngestionBatch.findFirstOrThrow({
      where: { merchant_id: merchantId, id: res.body.data.batch_id },
      select: { channel: true, created_count: true },
    });
    assert.deepEqual(history, { channel: 'FILE', created_count: 2 });
    const lineage = await db.orderIngestion.findMany({
      where: { merchant_id: merchantId },
      orderBy: { source_row: 'asc' },
    });
    assert.deepEqual(
      lineage.map((l) => [l.channel, l.raw_source_file_id, l.raw_source_file_sha256, l.source_row]),
      [
        ['FILE', file.id, file.sha256, 2],
        ['FILE', file.id, file.sha256, 3],
      ]
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { merchant_id: merchantId, action: 'ORDER_INGEST', entity_id: res.body.data.batch_id },
    });
    const trail = JSON.stringify(audit);
    assert.ok(trail.includes(file.sha256));
    assert.equal(trail.includes('orders.csv') || trail.includes('0901234567'), false);

    // Same idempotency: the resend replays, an id ingested by API replays, a changed payload conflicts.
    const again = await owner.ingestFile(body).expect(200);
    assert.deepEqual(outcomes(again), ['REPLAYED', 'REPLAYED']);
    const api = await owner
      .ingest({
        source_system: 'PANCAKE',
        orders: [{ external_order_id: `${run}-A1`, order: order(warehouseId, 'A1') }],
      })
      .expect(200);
    assert.deepEqual(outcomes(api), ['CREATED']);
    const mixed = await owner
      .ingestFile({
        ...body,
        orders: [
          fileRow(4, 'A1', order(warehouseId, 'A1')),
          fileRow(5, 'F1', order(warehouseId, 'F1', 1)),
          fileRow(6, 'F6', order(warehouseId, 'F6')),
          fileRow(6, 'F7', order(warehouseId, 'F7')),
          fileRow(2, 'F8', order(warehouseId, 'F8')),
        ],
      })
      .expect(200);
    assert.deepEqual(outcomes(mixed), [
      'REPLAYED',
      'IDEMPOTENCY_CONFLICT',
      'CREATED',
      'VALIDATION_ERROR',
      'SOURCE_ROW_CONFLICT',
    ]);
    assert.equal(mixed.body.data.rows[3].error.fields[0].field, 'orders[3].source_row');
    assert.equal(mixed.body.data.rows[4].error.status, 409);
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 4);
  });

  it('AC-SRC-02-07: a foreign, statement, malformed or missing file is 404 after access checks', async () => {
    const mine = await shop();
    const other = await shop();
    const owner = await member(mine.merchantId);
    const stranger = await member(other.merchantId);
    const foreign = await rawFile(other.merchantId, stranger.userId);
    const statement = await rawFile(mine.merchantId, owner.userId, 'CARRIER_STATEMENT');
    const orders = [fileRow(1, 'N1', order(mine.warehouseId, 'N1'))];
    for (const raw_import_id of [foreign.id, statement.id, 'not-a-uuid', randomUUID()]) {
      const res = await owner
        .ingestFile({ source_system: 'PANCAKE', raw_import_id, orders })
        .expect(404);
      assert.equal(res.body.error.code, 'RAW_IMPORT_NOT_FOUND');
      assert.ok(res.body.meta.correlation_id);
    }
    const body = { source_system: 'PANCAKE', raw_import_id: foreign.id, orders };
    await request(app.getHttpServer()).post(fileRoute).send(body).expect(401);
    const accountant = await member(mine.merchantId, 'ACCOUNTANT', [mine.warehouseId]);
    await accountant.ingestFile(body).expect(403);
    const missing = await owner.ingestFile({ source_system: 'PANCAKE', orders }).expect(400);
    assert.equal(missing.body.error.code, 'VALIDATION_ERROR');
    assert.equal(await db.order.count({ where: { merchant_id: mine.merchantId } }), 0);
    assert.equal(await db.orderIngestion.count({ where: { merchant_id: mine.merchantId } }), 0);
  });
});
