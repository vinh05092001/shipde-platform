import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/shipment-drafts';
const MARKER = 'avl02-recipient-marker';

test('FEAT-AVL-02 no-option recovery over HTTP + PostgreSQL', async (t) => {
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
  const { ShippingRecoveryModule } = await import('./shipping-recovery.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [ShippingRecoveryModule] })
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
    await db.merchant.create({ data: { id: merchantId, name: 'Recovery test', code: merchantId } });
    merchants.push(merchantId);
    return { merchantId, w1: await warehouse(merchantId), w2: await warehouse(merchantId) };
  }

  /** A draft at version 1 for a new order; `complete` adds the district and ward. */
  async function draft(merchant_id: string, warehouse_id: string | null, complete: boolean) {
    const order = await db.order.create({
      data: {
        ...{ merchant_id, warehouse_id, source_type: 'manual', order_code: `AVL-${randomUUID()}` },
        ...{ created_at: new Date(), declared_weight_g: 500 },
        ...{ recipient_name: MARKER, recipient_phone: '0900000000' },
        ...{ recipient_province: MARKER, recipient_address: MARKER },
        recipient_district: complete ? MARKER : null,
        recipient_ward: complete ? MARKER : null,
        fee_payer: 'SHOP',
      },
    });
    const [by, money] = [randomUUID(), { declared_value_vnd: 0n, cod_vnd: 0n }];
    const row = await db.shipmentDraft.create({
      data: {
        ...{ merchant_id, order_id: order.id, created_by: by, updated_by: by },
        ...{ create_idempotency_key: `avl02-${randomUUID()}`, create_request_hash: 'a'.repeat(64) },
        versions: {
          create: { version: 1, weight_gram: 500, fee_payer: 'SHOP', created_by: by, ...money },
        },
      },
    });
    return row.id;
  }

  async function account(
    merchant_id: string,
    carrier_code: CarrierCodeEnum,
    status: string,
    warehouse_id: string | null = null
  ) {
    const row = await db.carrierAccount.create({
      data: {
        merchant_id,
        carrier_code,
        label: randomUUID(),
        encrypted_credentials: 'synthetic',
        ...{ status, environment: 'sandbox', permission_profile: 'ACTION', warehouse_id },
      },
    });
    return row.id;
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
          .get(`${route}/${id}/recovery`)
          .set('Authorization', auth);
        return cid ? req.set('X-Correlation-Id', cid) : req;
      },
    };
  }

  const A = await shop();
  const ownerA = await member(A.merchantId);
  const ready = await account(A.merchantId, 'GHN', 'ACTIVE');
  const down = await account(A.merchantId, 'GHN', 'DEGRADED', A.w1);
  await account(A.merchantId, 'GHTK', 'ACTIVE', A.w2);
  const incomplete = await draft(A.merchantId, A.w1, false);

  await t.test(
    'AC-AVL-02-04: reasons and recovery actions for a draft with no option',
    async () => {
      const cid = randomUUID();
      const res = await ownerA.read(incomplete, cid).expect(200);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.equal(res.headers.etag, undefined);
      assert.equal(res.body.meta.correlation_id, cid);
      assert.doesNotMatch(res.text, new RegExp(MARKER));
      const data = res.body.data;
      assert.deepEqual(
        { ...data, accounts: undefined },
        {
          draft_id: incomplete,
          draft_version: 1,
          evidence_date: '2026-08-24',
          no_option: true,
          actions: ['EDIT_INPUT', 'RETRY', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
          editable: true,
          input_issues: [
            { field: 'recipient_district', code: 'REQUIRED' },
            { field: 'recipient_ward', code: 'REQUIRED' },
          ],
          accounts: undefined,
        }
      );
      // The account bound to the other warehouse is not offered; the outage is never unsupported.
      assert.deepEqual(
        data.accounts.map((a: { account_id: string; outcome: string }) => [
          a.account_id,
          a.outcome,
        ]),
        [
          [ready, 'CHECKABLE'],
          [down, 'UNKNOWN_ERROR'],
        ]
      );
      const again = await ownerA.read(incomplete).expect(200);
      assert.deepEqual(again.body.data, data);
      const row = await db.shipmentDraft.findFirstOrThrow({ where: { id: incomplete } });
      assert.equal(row.version, 1);
    }
  );

  await t.test(
    'AC-AVL-02-04: a complete draft with a checkable account has an option',
    async () => {
      const complete = await draft(A.merchantId, A.w1, true);
      const res = await ownerA.read(complete).expect(200);
      assert.equal(res.body.data.no_option, false);
      assert.deepEqual(res.body.data.actions, ['RETRY', 'CHECK_OPTIONS']);
      assert.deepEqual(res.body.data.input_issues, []);
    }
  );

  await t.test(
    'AC-AVL-02-05: another shop, out-of-scope and malformed ids look missing',
    async () => {
      const B = await shop();
      const ownerB = await member(B.merchantId);
      const { code: w2 } = await db.warehouse.findFirstOrThrow({ where: { id: A.w2 } });
      const scoped = await member(A.merchantId, 'OPS_CSKH', { warehouse_scopes: [w2] });
      const probes = [
        () => ownerB.read(incomplete),
        () => scoped.read(incomplete),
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

  await t.test('AC-AVL-02-06: session, permission and account scope gate the read', async () => {
    const anon = await request(app.getHttpServer()).get(`${route}/${incomplete}/recovery`);
    assert.equal(anon.status, 401);
    assert.ok(anon.body.meta.correlation_id);
    const anonMalformed = await request(app.getHttpServer()).get(`${route}/%FF/recovery`);
    assert.equal(anonMalformed.status, 401);
    const warehouseRole = await member(A.merchantId, 'WAREHOUSE', { warehouse_scopes: ['*'] });
    const denied = await warehouseRole.read(incomplete).expect(403);
    assert.ok(denied.body.meta.correlation_id);
    // A scoped operator sees the draft but only the account granted to them.
    const { code: w1 } = await db.warehouse.findFirstOrThrow({ where: { id: A.w1 } });
    const scoped = await member(A.merchantId, 'OPS_CSKH', {
      warehouse_scopes: [w1],
      carrier_account_scopes: [down],
    });
    const res = await scoped.read(incomplete).expect(200);
    assert.deepEqual(
      res.body.data.accounts.map((a: { account_id: string }) => a.account_id),
      [down]
    );
    assert.equal(res.body.data.no_option, true);
    const none = await member(A.merchantId, 'OPS_CSKH', { warehouse_scopes: [w1] });
    const empty = await none.read(incomplete).expect(200);
    assert.deepEqual(empty.body.data.accounts, []);
    assert.ok(empty.body.data.actions.includes('CONNECT_CARRIER'));
  });
});
