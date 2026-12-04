import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { AuditRunResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseUser: string;
let otherOwner: string;
let cardId = '';
const shipments: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Audit run fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
  return { token, sid };
}

async function warehouse(merchant: string, code: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Hà Nội',
      address_json: {},
    },
  });
  return row.id;
}

async function shipment(merchant: string, key: string, wh: string | null, account: string) {
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Đà Nẵng',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: `RUN${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: wh,
      declared_weight_g: 1200,
    },
  });
  shipments[key] = row.id;
}

const post = (token: string | null, id: string, key: string | null = randomUUID()) => {
  let req = request(app.getHttpServer())
    .post(`/api/v1/shipments/${id}/audit-runs`)
    .set('x-correlation-id', randomUUID());
  if (key !== null) req = req.set('Idempotency-Key', key);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const get = (token: string, id: string) =>
  request(app.getHttpServer())
    .get(`/api/v1/audit-runs/${id}`)
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${token}`);
const run = (res: request.Response) => (res.body as AuditRunResponse).data;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Audit run Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Audit run shop' })),
  });
  const granted = await warehouse(shop, `WH-A-${shop.slice(0, 8)}`);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds both reconciliation permissions; this user is granted the first warehouse.
  scoped = (await session(shop, 'ACCOUNTANT', [granted])).token;
  warehouseUser = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  const account = await db.carrierAccount.create({
    data: { merchant_id: shop, carrier_code: 'GHN', label: 'run', encrypted_credentials: 'x' },
  });
  const card = await db.rateCard.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account.id,
      effective_from: new Date('2020-01-01T00:00:00Z'),
      checksum: 'f'.repeat(64),
      tiers: {
        create: [
          { route_type: 'INTER_PROVINCE', weight_from_g: 0, weight_to_g: 3000, base_fee: 30_000n },
        ],
      },
    },
  });
  cardId = card.id;
  await shipment(shop, 'main', granted, account.id);
  await shipment(shop, 'second', granted, account.id);
  await shipment(shop, 'race', granted, account.id);
  await shipment(shop, 'hidden', hidden, account.id);
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-AUD-08-01 AC-AUD-08-02 runs snapshot what they read; a rerun never rewrites', async () => {
  const res = await post(owner, shipments.main);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const first = run(res);
  assert.equal(first.run_number, 1);
  assert.equal(first.previous_run_id, null);
  assert.equal(first.rules.rate_cards[0].id, cardId);
  assert.equal(first.rules.tiers[0].base_fee, 30_000);
  assert.equal(first.inputs.route_type, 'INTER_PROVINCE');
  assert.equal(first.result.expected_total, 30_000);
  await db.rateTier.updateMany({ where: { rate_card_id: cardId }, data: { base_fee: 35_000n } });
  const second = run(await post(owner, shipments.main));
  assert.equal(second.run_number, 2);
  assert.equal(second.previous_run_id, first.id);
  assert.equal(second.result.expected_total, 35_000);
  assert.notEqual(second.input_snapshot_hash, first.input_snapshot_hash);
  assert.deepEqual(run(await get(owner, first.id)), first);
  // D2: the database refuses any rewrite of a stored run.
  await assert.rejects(
    db.$executeRaw`UPDATE audit_runs SET run_number = run_number WHERE id = ${first.id}::uuid`
  );
  const rows = await db.auditRun.count({
    where: { merchant_id: shop, shipment_id: shipments.main },
  });
  assert.equal(rows, 2);
});

test('AC-AUD-08-03 a replayed key returns its run; reuse elsewhere or no key is refused', async () => {
  const key = `replay-${randomUUID()}`;
  const created = await post(owner, shipments.second, key);
  assert.equal(created.status, 201);
  const replay = await post(owner, shipments.second, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(run(replay), run(created));
  denied(await post(owner, shipments.main, key), 409, 'IDEMPOTENCY_CONFLICT');
  denied(await post(owner, shipments.second, null), 400, 'VALIDATION_ERROR');
});

test('AC-AUD-08-04 concurrent runs of one shipment get consecutive numbers', async () => {
  const results = await Promise.all(
    [1, 2].map(async () => {
      const res = await post(owner, shipments.race);
      return res;
    })
  );
  for (const res of results) assert.ok([201, 409].includes(res.status), String(res.status));
  const numbers = results.filter((r) => r.status === 201).map((r) => run(r).run_number);
  assert.ok(numbers.length >= 1);
  const stored = await db.auditRun.findMany({
    where: { merchant_id: shop, shipment_id: shipments.race },
    orderBy: { run_number: 'asc' },
    select: { run_number: true, previous_run_id: true, id: true },
  });
  assert.deepEqual(
    stored.map((r) => r.run_number),
    stored.map((_, i) => i + 1)
  );
  for (let i = 1; i < stored.length; i++) assert.equal(stored[i].previous_run_id, stored[i - 1].id);
});

test('AC-AUD-08-05 out-of-scope, foreign, unknown and malformed ids are the same 404', async () => {
  const mine = run(await post(owner, shipments.second));
  assert.equal((await post(scoped, shipments.main)).status, 201);
  denied(await post(scoped, shipments.hidden), 404, 'RESOURCE_NOT_FOUND');
  denied(await post(otherOwner, shipments.main), 404, 'RESOURCE_NOT_FOUND');
  denied(await get(otherOwner, mine.id), 404, 'RESOURCE_NOT_FOUND');
  denied(await post(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await post(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await get(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  const hiddenRun = run(await post(owner, shipments.hidden));
  denied(await get(scoped, hiddenRun.id), 404, 'RESOURCE_NOT_FOUND');
  const audits = await db.auditLog.count({
    where: { merchant_id: shop, action: 'AUDIT_RUN_CREATE_DENIED', entity_id: shipments.hidden },
  });
  assert.equal(audits, 1);
});

test('AC-AUD-08-06 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await post(null, shipments.main), 401, 'UNAUTHENTICATED');
  denied(await post(warehouseUser, shipments.main), 403, 'FORBIDDEN');
  const withBody = await post(owner, shipments.main)
    .set('Content-Type', 'application/json')
    .send('{"x":1}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await post(ended.token, shipments.main);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
