import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { signAccessToken } from '../auth/token.util';

describe('FEAT-SRC-01 A2 order list', () => {
  let db: PrismaService;
  let app: INestApplication;
  const merchants: string[] = [];
  const route = '/api/v1/orders';
  const signingKey = randomUUID();
  const previous = { url: process.env.DATABASE_URL, secret: process.env.AUTH_TOKEN_SECRET };

  before(async () => {
    // D9: an injected, dedicated database only; no fallback, checked before any setup.
    // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
    const ciUrl =
      process.env.GITHUB_ACTIONS === 'true'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url = process.env.DATABASE_URL?.trim() || ciUrl;
    const target = url && URL.canParse(url) ? new URL(url) : null;
    if (
      !url ||
      !target ||
      !/^postgres(?:ql)?:$/.test(target.protocol) ||
      !target.hostname ||
      target.pathname.length < 2
    )
      throw new Error(
        '[FAIL_CLOSED] Order list Supertests require an injected PostgreSQL DATABASE_URL.'
      );
    process.env.DATABASE_URL = url;
    process.env.AUTH_TOKEN_SECRET = signingKey;
    const { APP_CONFIG } = await import('../config.token.js');
    const { PrismaService } = await import('../prisma/prisma.service.js');
    const { RbacService } = await import('../rbac/rbac.service.js');
    const { OrdersModule } = await import('./orders.module.js');
    db = new PrismaService({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [OrdersModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({})
      .overrideProvider(PrismaService)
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
      process.env.DATABASE_URL = previous.url;
      process.env.AUTH_TOKEN_SECRET = previous.secret;
    }
  });

  async function warehouse(merchant_id: string) {
    return db.warehouse.create({
      data: {
        merchant_id,
        name: 'Kho thử',
        code: `WH-${randomUUID().slice(0, 8)}`,
        contact_name: 'Fixture',
        contact_phone: 'synthetic',
        address_line: 'Fixture',
        district: 'Fixture',
        city: 'Fixture',
        address_json: {},
      },
    });
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'List test', code: merchantId } });
    merchants.push(merchantId);
    return merchantId;
  }

  async function member(merchantId: string, role: RoleEnum, warehouse_scopes: string[] = []) {
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'List user',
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
    return (query = '') =>
      request(app.getHttpServer()).get(`${route}${query}`).set('Authorization', `Bearer ${token}`);
  }

  async function seed(merchant_id: string, code: string, warehouse_id: string | null, at: string) {
    const row = await db.order.create({
      data: {
        merchant_id,
        warehouse_id,
        source_type: 'manual',
        order_code: code,
        created_at: new Date(at),
        cod_amount: 100000n,
        recipient_name: `Trần Thị ${code}`,
        recipient_phone: '0901234567',
        recipient_province: 'Hà Nội',
        recipient_address: 'Số 1 Tràng Tiền',
        fee_payer: 'SHOP',
      },
    });
    return row.id;
  }

  const codes = (res: { body: { data: { source_order_code: string }[] } }) =>
    res.body.data.map((row) => row.source_order_code);

  it('AC-COM-12-01: the deployed order and shipment query indexes exist', async () => {
    const rows = await db.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()
        AND ((tablename = 'orders' AND indexname IN (
          'orders_merchant_id_recipient_phone_idx', 'orders_search_trgm_idx'))
          OR (tablename = 'shipments' AND indexname IN (
            'shipments_merchant_id_created_at_id_idx', 'shipments_order_id_idx', 'shipments_search_trgm_idx')))
      ORDER BY indexname`;
    assert.deepEqual(
      rows.map((row) => row.indexname),
      [
        'orders_merchant_id_recipient_phone_idx',
        'orders_search_trgm_idx',
        'shipments_merchant_id_created_at_id_idx',
        'shipments_order_id_idx',
        'shipments_search_trgm_idx',
      ]
    );
  });

  it('AC-COM-12-02: a selective name filter can use the trigram index', async () => {
    const merchant = await shop();
    await seed(merchant, 'NEEDLE', null, '2026-12-01T00:00:00Z');
    const owner = await member(merchant, 'OWNER');
    assert.deepEqual(codes(await owner('?recipient_name=eedl').expect(200)), ['NEEDLE']);

    await db.$transaction(async (tx) => {
      // Give the planner a common tenant and a rare substring. Otherwise even with seqscans
      // disabled, a tenant B-tree can be cheaper than GIN on a nearly empty CI database.
      // Flush pending GIN entries during fixture insertion instead of waiting for autovacuum.
      await tx.$executeRaw`SET LOCAL gin_pending_list_limit = '64kB'`;
      await tx.$executeRaw`
        INSERT INTO orders (id, merchant_id, order_code, created_at, recipient_name,
                            recipient_phone, recipient_province, recipient_address)
        SELECT gen_random_uuid(), ${merchant}::uuid, 'PLAN-' || n, now(), 'List fixture',
               'fixture', 'fixture', 'fixture' FROM generate_series(1, 4096) AS n`;
      await tx.$executeRaw`ANALYZE orders`;
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      const plan = await tx.$queryRaw<{ 'QUERY PLAN': string }[]>`
        EXPLAIN SELECT id, recipient_name FROM orders
        WHERE merchant_id = ${merchant}::uuid AND recipient_name ILIKE '%eedl%'
        ORDER BY created_at DESC, id DESC LIMIT 51`;
      assert.match(
        plan.map((line) => line['QUERY PLAN']).join('\n'),
        /Index Scan on orders_search_trgm_idx/
      );
    });
  });

  it('AC-SRC-01-08: a scoped user pages through only in-scope orders, newest first', async () => {
    const shopA = await shop();
    const shopB = await shop();
    const w1 = await warehouse(shopA);
    const w2 = await warehouse(shopA);
    const tag = randomUUID().slice(0, 6);
    // W1 orders store the warehouse by id and by code; W2 and legacy rows are out of a W1 scope.
    await seed(shopA, `A1-${tag}`, w1.id, '2026-11-30T16:59:00Z');
    await seed(shopA, `A2-${tag}`, w1.code, '2026-11-30T17:00:00Z');
    await seed(shopA, `A3-${tag}`, w1.id, '2026-12-01T16:59:59Z');
    await seed(shopA, `A4-${tag}`, w2.id, '2026-12-01T12:00:00Z');
    await seed(shopA, `A5-${tag}`, null, '2026-12-01T13:00:00Z');
    await seed(shopB, `B1-${tag}`, (await warehouse(shopB)).id, '2026-12-01T14:00:00Z');

    const scoped = await member(shopA, 'WAREHOUSE', [w1.code]);
    const first = await scoped('?page_size=2').expect(200);
    assert.equal(first.headers['cache-control'], 'private, no-store');
    assert.equal(first.headers.etag, undefined);
    assert.deepEqual(codes(first), [`A3-${tag}`, `A2-${tag}`]);
    assert.deepEqual(first.body.meta, {
      correlation_id: first.body.meta.correlation_id,
      page: 1,
      page_size: 2,
      has_more: true,
    });
    const second = await scoped('?page_size=2&page=2').expect(200);
    assert.deepEqual(codes(second), [`A1-${tag}`]);
    assert.equal(second.body.meta.has_more, false);
    assert.equal(second.body.data[0].recipient.phone, '090****567');
    assert.equal(second.body.data[0].pii_masked, true);
    assert.equal(JSON.stringify(second.body).includes('Tràng Tiền'), false);

    // Filters: exact code, the +84 form of the phone, part of the name and a Vietnam calendar day.
    const byCode = await scoped(`?source_order_code=A2-${tag}`).expect(200);
    assert.deepEqual(codes(byCode), [`A2-${tag}`]);
    // Without pii:unmask a phone match would confirm a masked number (D13).
    const phoneDenied = await scoped('?recipient_phone=%2B84901234567').expect(403);
    assert.equal(phoneDenied.body.error.code, 'FORBIDDEN');
    const byName = await scoped(`?recipient_name=${encodeURIComponent(`thị a1-${tag}`)}`).expect(
      200
    );
    assert.deepEqual(codes(byName), [`A1-${tag}`]);
    const byDay = await scoped('?created_from=2026-12-01&created_to=2026-12-01').expect(200);
    assert.deepEqual(codes(byDay), [`A3-${tag}`, `A2-${tag}`]);
    const outside = await scoped(`?source_order_code=A4-${tag}`).expect(200);
    assert.deepEqual(outside.body.data, []);

    // The owner is unscoped and unmasked; another shop's owner sees none of shop A's orders.
    const owner = await member(shopA, 'OWNER');
    const all = await owner('?created_from=2026-11-30').expect(200);
    assert.equal(all.body.data.length, 5);
    assert.equal(all.body.data[0].recipient.phone, '0901234567');
    const byPhone = await owner('?recipient_phone=%2B84901234567&created_from=2026-11-30');
    assert.equal(byPhone.status, 200);
    assert.equal(byPhone.body.data.length, 5);
    const stranger = await member(shopB, 'OWNER');
    assert.deepEqual(codes(await stranger(`?source_order_code=A1-${tag}`).expect(200)), []);
    assert.deepEqual(codes(await stranger().expect(200)), [`B1-${tag}`]);

    // Empty scope reaches nothing; bad parameters and missing sessions use the envelope.
    const unscoped = await member(shopA, 'WAREHOUSE');
    assert.deepEqual((await unscoped().expect(200)).body.data, []);
    const bad = await scoped('?page_size=201&page=0').expect(400);
    assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
    assert.equal(bad.headers['cache-control'], 'private, no-store');
    assert.ok(bad.body.meta.correlation_id);
    const anonymous = await request(app.getHttpServer()).get(route).expect(401);
    assert.ok(anonymous.body.meta.correlation_id);
  });
});
