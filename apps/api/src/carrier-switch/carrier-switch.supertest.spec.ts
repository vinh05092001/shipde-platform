import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/shipments';

test('FEAT-SHP-07 carrier switch plan over HTTP + PostgreSQL', async (t) => {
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
    /^postgres(ql)?:$/.test(parsed.protocol) && parsed.hostname && parsed.pathname.length > 1,
    'DATABASE_URL must name a PostgreSQL host and database'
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
  const { CARRIER_CREATE_GATEWAY } = await import('../shipment-create/carrier-create-gateway');
  const { CarrierSwitchModule } = await import('./carrier-switch.module');
  const { applyBodyParsers } = await import('../body-parsers');

  // A wired create adapter for every carrier, so the capability evidence decides (D4).
  const never = () => Promise.reject(new Error('the plan never calls a carrier'));
  const wired = {
    supportsCreate: () => true,
    supportsLookup: () => false,
    create: never,
    lookup: never,
  };
  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [CarrierSwitchModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .overrideProvider(CARRIER_CREATE_GATEWAY)
    .useValue(wired)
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
      // Handover items hold their shipment with NO ACTION; the request cascade removes them first.
      await db.pickupRequest.deleteMany({ where: { merchant_id } });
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

  async function warehouse(merchant_id: string) {
    const row = await db.warehouse.create({
      data: {
        ...{ merchant_id, name: 'Kho thử', code: randomUUID(), contact_name: 'Fixture' },
        ...{ contact_phone: 'synthetic', address_line: 'Fixture', district: 'Fixture' },
        ...{ city: 'Fixture', address_json: {} },
      },
    });
    return row.id;
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Switch test', code: merchantId } });
    merchants.push(merchantId);
    return { merchantId, w1: await warehouse(merchantId), w2: await warehouse(merchantId) };
  }

  // D4 lists accounts oldest first with the id as tie-break. Back-to-back inserts can share a
  // created_at millisecond, and then the random id decides the order, so each fixture account
  // gets its own second and the expected order is the creation order.
  const createdBase = Date.now() - 3_600_000;
  let created = 0;
  async function account(
    merchant_id: string,
    carrier_code: CarrierCodeEnum,
    status: string,
    warehouse_id: string | null = null
  ) {
    created += 1;
    const row = await db.carrierAccount.create({
      data: {
        ...{ merchant_id, carrier_code, label: randomUUID(), encrypted_credentials: 'synthetic' },
        ...{ status, environment: 'sandbox', permission_profile: 'ACTION', warehouse_id },
        created_at: new Date(createdBase + created * 1000),
      },
    });
    return row.id;
  }

  /** A shipment of a new order from `warehouse_id`, with an optional later carrier scan. */
  async function shipment(
    merchant_id: string,
    warehouse_id: string,
    carrier_account_id: string,
    current_status: ShipmentStatusEnum,
    scanned?: ShipmentStatusEnum
  ) {
    const order_code = `SHP07-${randomUUID()}`;
    const order = await db.order.create({
      data: {
        ...{ merchant_id, warehouse_id, source_type: 'manual', order_code },
        ...{ created_at: new Date(), declared_weight_g: 500, fee_payer: 'SHOP' },
        ...{ recipient_name: 'Fixture', recipient_phone: '0900000000' },
        ...{ recipient_province: 'Fixture', recipient_address: 'Fixture' },
      },
    });
    const row = await db.shipment.create({
      data: {
        ...{ merchant_id, order_id: order.id, order_code, carrier_code: 'GHN' },
        ...{ carrier_account_id, warehouse_id, current_status },
        tracking_code: `SW${randomUUID().replaceAll('-', '').toUpperCase()}`,
      },
    });
    if (scanned)
      await db.shipmentEvent.create({
        data: {
          ...{ shipment_id: row.id, raw_status: `raw-${scanned}`, normalized_status: scanned },
          ...{ occurred_at: new Date(), source: 'WEBHOOK' },
        },
      });
    return row.id;
  }

  /** FEAT-PUP-02: a pickup request of `shipment_id` whose handover recorded `outcome` for it. */
  async function handover(
    merchant_id: string,
    warehouse_id: string,
    carrier_account_id: string,
    shipment_id: string,
    outcome: 'HANDED_OVER' | 'MISSING'
  ) {
    const start = Date.now() - 86_400_000;
    const digest = () => createHash('sha256').update(randomUUID()).digest('hex');
    const req = await db.pickupRequest.create({
      data: {
        ...{ merchant_id, carrier_account_id, carrier_code: 'GHN', warehouse_id },
        ...{ pickup_date: new Date(start), shift: 'MORNING' },
        ...{ window_start: new Date(start), window_end: new Date(start + 4 * 3_600_000) },
        ...{ idempotency_key: `fixture-${randomUUID()}`, request_hash: digest() },
        created_by: randomUUID(),
        items: { create: [{ shipment_id }] },
      },
    });
    const handed = outcome === 'HANDED_OVER' ? 1 : 0;
    await db.pickupHandover.create({
      data: {
        ...{ merchant_id, pickup_request_id: req.id, expected_count: 1, handed_over_count: handed },
        ...{ status: handed ? 'COMPLETE' : 'PARTIAL', recorded_by: randomUUID() },
        ...{ idempotency_key: `fixture-${randomUUID()}`, request_hash: digest() },
        items: { create: [{ shipment_id, outcome }] },
      },
    });
  }

  async function member(
    merchantId: string,
    role: RoleEnum = 'OWNER',
    scopes: { warehouse_scopes?: string[]; carrier_account_scopes?: string[] } = {}
  ) {
    const [userId, sessionId] = [randomUUID(), randomUUID()];
    await db.user.create({
      data: {
        ...{ id: userId, merchant_id: merchantId, role, status: 'active', ...scopes },
        ...{ full_name: 'Test user', password_hash: randomUUID() },
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role, st: 'ACTIVE' },
      signingKey,
      300
    );
    await db.deviceSession.create({
      data: {
        ...{ id: sessionId, merchant_id: merchantId, user_id: userId, device_id: randomUUID() },
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    const auth = `Bearer ${token}`;
    return {
      read: (id: string, cid?: string) => {
        const req = request(app.getHttpServer())
          .get(`${route}/${id}/carrier-switch`)
          .set('Authorization', auth);
        return cid ? req.set('X-Correlation-Id', cid) : req;
      },
    };
  }

  const A = await shop();
  const ownerA = await member(A.merchantId);
  const current = await account(A.merchantId, 'GHN', 'ACTIVE');
  const ghn = await account(A.merchantId, 'GHN', 'ACTIVE');
  const vtp = await account(A.merchantId, 'VIETTEL_POST', 'ACTIVE');
  const down = await account(A.merchantId, 'GHTK', 'DEGRADED', A.w1);
  await account(A.merchantId, 'GHN', 'ACTIVE', A.w2);
  const before = await shipment(A.merchantId, A.w1, current, 'PICKING');
  const accounts = (res: request.Response) =>
    res.body.data.accounts.map((a: { account_id: string; outcome: string }) => [
      a.account_id,
      a.outcome,
    ]);

  await t.test('AC-SHP-07-04: a shipment before pickup may switch to a ready account', async () => {
    const cid = randomUUID();
    const res = await ownerA.read(before, cid).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.equal(res.body.meta.correlation_id, cid);
    assert.deepEqual(
      { ...res.body.data, accounts: undefined },
      {
        shipment_id: before,
        shipment_version: 1,
        carrier_account_id: current,
        carrier_code: 'GHN',
        status: 'PICKING',
        stage: 'BEFORE_PICKUP',
        switchable: true,
        blocked_reason: null,
        accounts: undefined,
      }
    );
    // The current account and the account bound to the other warehouse are not offered.
    assert.deepEqual(accounts(res), [
      [ghn, 'READY'],
      [vtp, 'CARRIER_UNSUPPORTED'],
      [down, 'ACCOUNT_NOT_USABLE'],
    ]);
    const again = await ownerA.read(before).expect(200);
    assert.deepEqual(again.body.data, res.body.data);
    const row = await db.shipment.findFirstOrThrow({ where: { id: before } });
    assert.deepEqual([row.version, row.carrier_account_id], [1, current]);
  });

  await t.test('AC-SHP-07-01: after pickup or closed, no switch and no accounts', async () => {
    const cases: [ShipmentStatusEnum, ShipmentStatusEnum | undefined, string, string, string][] = [
      ['PICKING', 'IN_TRANSIT', 'IN_TRANSIT', 'AFTER_PICKUP', 'AFTER_PICKUP'],
      ['OUT_FOR_DELIVERY', undefined, 'OUT_FOR_DELIVERY', 'AFTER_PICKUP', 'AFTER_PICKUP'],
      ['PICKING', 'CANCELLED', 'CANCELLED', 'CLOSED', 'SHIPMENT_CLOSED'],
      ['DELIVERED', undefined, 'DELIVERED', 'CLOSED', 'SHIPMENT_CLOSED'],
    ];
    for (const [stored, scanned, status, stage, reason] of cases) {
      const id = await shipment(A.merchantId, A.w1, current, stored, scanned);
      const res = await ownerA.read(id).expect(200);
      const { status: s, stage: g, switchable, blocked_reason, accounts: a } = res.body.data;
      assert.deepEqual([s, g, switchable, blocked_reason, a], [status, stage, false, reason, []]);
    }
  });

  await t.test(
    'AC-SHP-07-01: a parcel handed over in a pickup request is past pickup',
    async () => {
      const plan = async (id: string) => {
        const res = await ownerA.read(id).expect(200);
        const { status, stage, switchable, blocked_reason, accounts: a } = res.body.data;
        return [status, stage, switchable, blocked_reason, a.length];
      };
      // FEAT-PUP-02 keeps the DRAFT status and adds no event; the handover record alone closes it.
      const handed = await shipment(A.merchantId, A.w1, current, 'DRAFT');
      await handover(A.merchantId, A.w1, current, handed, 'HANDED_OVER');
      assert.deepEqual(await plan(handed), ['DRAFT', 'AFTER_PICKUP', false, 'AFTER_PICKUP', 0]);
      // A parcel the courier did not take stays open, and so does one another shop recorded.
      const missing = await shipment(A.merchantId, A.w1, current, 'DRAFT');
      await handover(A.merchantId, A.w1, current, missing, 'MISSING');
      assert.deepEqual(await plan(missing), ['DRAFT', 'BEFORE_PICKUP', true, null, 3]);
      const C = await shop();
      const otherAccount = await account(C.merchantId, 'GHN', 'ACTIVE');
      const foreign = await shipment(A.merchantId, A.w1, current, 'DRAFT');
      await handover(C.merchantId, C.w1, otherAccount, foreign, 'HANDED_OVER');
      assert.deepEqual(await plan(foreign), ['DRAFT', 'BEFORE_PICKUP', true, null, 3]);
    }
  );

  await t.test(
    'AC-SHP-07-05: another shop, out-of-scope and malformed ids look missing',
    async () => {
      const B = await shop();
      const ownerB = await member(B.merchantId);
      const { code: w2 } = await db.warehouse.findFirstOrThrow({ where: { id: A.w2 } });
      const scoped = await member(A.merchantId, 'OPS_CSKH', { warehouse_scopes: [w2] });
      const probes = [
        () => ownerB.read(before),
        () => scoped.read(before),
        () => ownerA.read(randomUUID()),
        () => ownerA.read('not-a-uuid'),
        () => ownerA.read('%FF'),
      ];
      for (const probe of probes) {
        const res = await probe();
        assert.equal(res.status, 404);
        assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
        assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
        assert.doesNotMatch(res.text, /%FF|not-a-uuid/i);
      }
    }
  );

  await t.test('AC-SHP-07-06: session, permission, account grants and GET body', async () => {
    const anon = await request(app.getHttpServer()).get(`${route}/${before}/carrier-switch`);
    assert.equal(anon.status, 401);
    assert.ok(anon.body.meta.correlation_id);
    const anonMalformed = await request(app.getHttpServer()).get(`${route}/%FF/carrier-switch`);
    assert.equal(anonMalformed.status, 401);
    const warehouseRole = await member(A.merchantId, 'WAREHOUSE', { warehouse_scopes: ['*'] });
    const denied = await warehouseRole.read(before).expect(403);
    assert.ok(denied.body.meta.correlation_id);
    const { code: w1 } = await db.warehouse.findFirstOrThrow({ where: { id: A.w1 } });
    const grants = { warehouse_scopes: [w1], carrier_account_scopes: [vtp] };
    const granted = await member(A.merchantId, 'OPS_CSKH', grants);
    const res = await granted.read(before).expect(200);
    assert.deepEqual(accounts(res), [[vtp, 'CARRIER_UNSUPPORTED']]);
    assert.equal(res.body.data.blocked_reason, 'NO_USABLE_ACCOUNT');
    const body = await ownerA.read(before).set('Content-Type', 'application/json').send('{}');
    assert.equal(body.status, 400);
    assert.equal(body.body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.headers['cache-control'], 'private, no-store');
  });
});
