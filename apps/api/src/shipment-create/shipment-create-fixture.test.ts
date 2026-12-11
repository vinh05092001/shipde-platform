import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import request from 'supertest';

/** Shared HTTP + PostgreSQL harness of the FEAT-SHP-02 supertests (not a test file itself). */
export const route = '/api/v1/shipment-drafts';

/** Scripted carrier: each call takes the next queued answer; calls are counted per kind. */
export const carrier = {
  creates: [] as unknown[],
  lookups: [] as unknown[],
  calls: { create: 0, lookup: 0 },
  lookup_supported: true,
  supportsCreate: (code: string) => code !== 'JT',
  supportsLookup() {
    return this.lookup_supported;
  },
  async create() {
    this.calls.create++;
    return this.creates.shift();
  },
  async lookup() {
    this.calls.lookup++;
    return this.lookups.shift();
  },
};

/**
 * Extra modules and provider overrides a later feature (FEAT-SHP-05) builds the same app with,
 * loaded only after the database URL is bound, like the modules here.
 */
type Extra = () => Promise<{ imports: Type[]; overrides: [symbol, unknown][] }>;

/** Binds the database, builds the app with the scripted carrier and returns fixture helpers. */
export async function createHarness(t: TestContext, load?: Extra) {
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
    parsed.protocol.startsWith('postgres') && parsed.hostname && parsed.pathname.length > 1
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
  const { ShipmentCreateModule } = await import('./shipment-create.module');
  const { CARRIER_CREATE_GATEWAY } = await import('./carrier-create-gateway');
  const { CARRIER_ADDRESS_READER } = await import(
    '../carrier-address-mapping/carrier-address-gate'
  );
  const { everyCodeMapped } = await import(
    '../carrier-address-mapping/carrier-address-gate.unit-support'
  );
  const { ShipmentCreateReconciler } = await import('./shipment-create-reconciler');
  const { applyBodyParsers } = await import('../body-parsers');

  const extra = load ? await load() : { imports: [], overrides: [] };
  const db = new PrismaService({ datasourceUrl: url });
  let builder = Test.createTestingModule({
    imports: [ShipmentDraftsModule, ShipmentCreateModule, ...extra.imports],
  })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .overrideProvider(CARRIER_CREATE_GATEWAY)
    .useValue(carrier)
    // FEAT-ADR-02 D10: every code maps unless a spec passes the real reader as an extra override.
    .overrideProvider(CARRIER_ADDRESS_READER)
    .useValue(everyCodeMapped);
  for (const [token, value] of extra.overrides)
    builder = builder.overrideProvider(token).useValue(value);
  const module = await builder.compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  // The scripted carrier answers in queue order: the background reconciler runs only when a test
  // calls its sweep, never on its timer (FEAT-SHP-02 D13).
  app.get(ShipmentCreateReconciler).onModuleDestroy();
  await app.get(RbacService).seedPromise;

  const merchants: string[] = [];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.shipmentUpdateCommand.deleteMany({ where: { merchant_id } });
      await db.shipmentCreateCommand.deleteMany({ where: { merchant_id } });
      await db.shipmentBulkCreateBatch.deleteMany({ where: { merchant_id } });
      await db.shipmentBulkCreateJob.deleteMany({ where: { merchant_id } });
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
    await db.merchant.create({ data: { id: merchantId, name: 'Create test', code: merchantId } });
    merchants.push(merchantId);
    return { merchantId, w1: await warehouse(merchantId), w2: await warehouse(merchantId) };
  }

  async function account(
    merchant_id: string,
    carrier_code: CarrierCodeEnum = 'GHN',
    status = 'ACTIVE'
  ) {
    const row = await db.carrierAccount.create({
      data: {
        merchant_id,
        carrier_code,
        label: randomUUID(),
        encrypted_credentials: randomUUID(),
        status,
        environment: 'sandbox',
        permission_profile: 'ACTION',
      },
    });
    return row.id;
  }

  async function sourceOrder(merchant_id: string, warehouse_id: string) {
    const row = await db.order.create({
      data: {
        merchant_id,
        warehouse_id,
        source_type: 'manual',
        order_code: `SHP2-${randomUUID()}`,
        created_at: new Date(),
        cod_amount: 300000n,
        declared_weight_g: 500,
        item_value: 250000n,
        recipient_name: 'Fixture',
        recipient_phone: '0900000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        fee_payer: 'RECIPIENT',
        // FEAT-ADR-01 A2 confirmed codes (synthetic); FEAT-ADR-02 D10 resolves them before a create.
        recipient_address_reference: 'fixture',
        recipient_province_code: '79',
        recipient_district_code: '760',
        recipient_ward_code: '26734',
      },
    });
    return row.id;
  }

  async function member(
    merchantId: string,
    role: RoleEnum = 'OWNER',
    scopes: string[] = [],
    accounts: string[] = []
  ) {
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
        carrier_account_scopes: accounts,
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
      draft: (order: string) =>
        http()
          .post(route)
          .set('Authorization', auth)
          .set('Idempotency-Key', key())
          .send({ source_order_id: order }),
      read: (id: string) => http().get(`${route}/${id}`).set('Authorization', auth),
      label: (id: string) => http().get(`/api/v1/shipments/${id}/label`).set('Authorization', auth),
      printLabels: (shipment_ids: string[]) =>
        http()
          .post('/api/v1/shipments/labels/print')
          .set('Authorization', auth)
          .send({ shipment_ids }),
      edit: (id: string, body: object) =>
        http().patch(`${route}/${id}`).set('Authorization', auth).send(body),
      // A string body is sent as raw JSON text, so repeated keys and fractions reach the parser.
      create: (id: string, body: object | string, k?: string, verb = 'create') => {
        const req = http()
          .post(`${route}/${id}/${verb}`)
          .set('Authorization', auth)
          .type('application/json');
        return (k ? req.set('Idempotency-Key', k) : req).send(body);
      },
      // FEAT-SHP-02 A2 manual settle of a command that waits for a person.
      settle: (id: string, body: object) =>
        http()
          .post(`${route}/${id}/create/reconcile`)
          .set('Authorization', auth)
          .type('application/json')
          .send(body),
      // FEAT-SHP-03 bulk create; a string body is sent as raw JSON text.
      bulk: (body: object | string, k?: string) => {
        const req = http()
          .post(`${route}/bulk-create`)
          .set('Authorization', auth)
          .type('application/json');
        return (k ? req.set('Idempotency-Key', k) : req).send(body);
      },
      // FEAT-SHP-03 A2 background job: start it, then read its progress and report.
      bulkJob: (body: object, k: string) =>
        http()
          .post(`${route}/bulk-create-jobs`)
          .set('Authorization', auth)
          .set('Idempotency-Key', k)
          .send(body),
      job: (id: string) => http().get(`${route}/bulk-create-jobs/${id}`).set('Authorization', auth),
    };
  }

  const key = () => `shp02-${randomUUID()}`;
  const A = await shop();
  const ownerA = await member(A.merchantId);
  const ghn = await account(A.merchantId);
  async function freshDraft(owner = ownerA, w = A.w1) {
    const res = await owner.draft(await sourceOrder(A.merchantId, w));
    assert.equal(res.status, 201);
    return res.body.data.id as string;
  }

  return { db, app, key, account, sourceOrder, shop, member, freshDraft, A, ownerA, ghn };
}
