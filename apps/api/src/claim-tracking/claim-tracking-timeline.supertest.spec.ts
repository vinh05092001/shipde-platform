import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ClaimTrackingResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { sweepUnpaidAlerts } from './claim-unpaid-alerts';

const runKey = randomUUID().slice(0, 8);
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HN = `HN-${runKey}`;
const HCM = `HCM-${runKey}`;
const HOURS = [4, 12, 24];
const PLACE = { contact_name: 'F', contact_phone: '0', address_line: 'F', district: 'F' };
let app: NestExpressApplication;
let db: PrismaService;
let owner: string, scoped: string, warehouseRole: string, otherOwner: string;

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: `CLM-04 A2 ${runKey}`,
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
  return token;
}

/** A SUBMITTED claim of 350 000 VND on a shipment stored at `wh`; returns the claim id. */
async function claim(merchant: string, wh: string) {
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: `${runKey}-${randomUUID()}`,
      encrypted_credentials: 'x',
    },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `CLM04A2-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code: `CLM${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: wh,
      current_status: 'DELIVERED',
    },
  });
  const row = await db.claim.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      claim_type: 'LOST',
      requested_amount: BigInt(350_000),
      status: 'SUBMITTED',
      deadline_at: new Date(Date.now() + 72 * 3600_000),
    },
  });
  return row.id;
}

const step = async (id: string, body: object) => {
  const res = await request(app.getHttpServer())
    .post(`/api/v1/claims/${id}/tracking-events`)
    .set('Authorization', `Bearer ${owner}`)
    .set('Idempotency-Key', `clm04a2-${randomUUID()}`)
    .send(body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
};
const read = (token: string | null, path: string) => {
  const req = request(app.getHttpServer()).get(`/api/v1/claims/${path}`);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const fail = (res: request.Response, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
};
/** Moves the claim's latest carrier response `hours` into the past. */
// Backdates the response and keeps the earlier steps before it, so the timeline order holds.
const age = async (claim_id: string, hours: number) => {
  const at = Date.now() - hours * 3_600_000;
  await db.claimTrackingEvent.updateMany({
    where: { claim_id, kind: { not: 'CARRIER_RESPONSE' } },
    data: { recorded_at: new Date(at - 60_000) },
  });
  return db.claimTrackingEvent.updateMany({
    where: { claim_id, kind: 'CARRIER_RESPONSE' },
    data: { recorded_at: new Date(at) },
  });
};
const outboxFor = (claim_id: string) =>
  db.outboxEvent.findMany({
    where: {
      idempotency_key: { contains: `:EVT-COM-09-14:` },
      payload: { path: ['source', 'id'], equals: claim_id },
    },
    orderBy: { created_at: 'asc' },
  });

before(async () => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Claim timeline Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const [{ AppModule }, { PrismaService }, { RbacService }, { applyBodyParsers }] =
    await Promise.all([
      import('../app.module.js'),
      import('../prisma/prisma.service.js'),
      import('../rbac/rbac.service.js'),
      import('../body-parsers.js'),
    ]);
  app = (
    await Test.createTestingModule({ imports: [AppModule] }).compile()
  ).createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: `CLM-04 A2 shop ${runKey}` })),
  });
  for (const code of [HN, HCM])
    await db.warehouse.create({
      data: { merchant_id: shop, code, name: code, ...PLACE, city: 'F', address_json: {} },
    });
  owner = await session(shop, 'OWNER');
  scoped = await session(shop, 'ACCOUNTANT', [HN]);
  warehouseRole = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
});

after(async () => {
  try {
    if (db) {
      await db.outboxEvent.deleteMany({
        where: { idempotency_key: { startsWith: `com09:outbox:${shop}:EVT-COM-09-14:` } },
      });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-CLM-04-08 and 10 the timeline shows the steps and the accepted-but-unpaid aging', async () => {
  const id = await claim(shop, HN);
  await step(id, { kind: 'CARRIER_REFERENCE', carrier_reference: `GHN-${runKey}` });
  await step(id, { kind: 'CARRIER_RESPONSE', outcome: 'ACCEPTED_FULL' });
  await age(id, 13);
  const res = await read(scoped, `${id}/tracking-events`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data } = res.body as ClaimTrackingResponse;
  assert.equal(data.claim_status, 'ACCEPTED');
  assert.deepEqual(
    [data.requested_amount, data.accepted_amount, data.recovered_amount],
    [350_000, 350_000, 0]
  );
  assert.deepEqual(
    data.events.map((e) => e.kind),
    ['CARRIER_REFERENCE', 'CARRIER_RESPONSE']
  );
  assert.equal(data.accepted_unpaid?.aging_tier, 2);
  assert.equal(data.days_since_last_response, 0);
  assert.equal(data.submitted_at, null, 'no FEAT-CLM-03 submission row');

  await db.claim.update({ where: { id }, data: { recovered_amount: BigInt(350_000) } });
  const paid = (await read(owner, `${id}/tracking-events`)).body as ClaimTrackingResponse;
  assert.equal(paid.data.accepted_unpaid, null);
});

test('AC-CLM-04-11 scope, session, permission and strict input on the read', async () => {
  const hcm = await claim(shop, HCM);
  fail(await read(scoped, `${hcm}/tracking-events`), 404, 'RESOURCE_NOT_FOUND');
  fail(await read(otherOwner, `${hcm}/tracking-events`), 404, 'RESOURCE_NOT_FOUND');
  fail(await read(owner, `${randomUUID()}/tracking-events`), 404, 'RESOURCE_NOT_FOUND');
  fail(await read(owner, 'not-a-uuid/tracking-events'), 404, 'RESOURCE_NOT_FOUND');
  fail(await read(owner, '%FF/tracking-events'), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await read(null, `${hcm}/tracking-events`)).status, 401);
  fail(await read(warehouseRole, `${hcm}/tracking-events`), 403, 'FORBIDDEN');
  fail(await read(owner, `${hcm}/tracking-events?limit=5`), 400, 'VALIDATION_ERROR');
  const malformed = await read(owner, `${hcm}/tracking-events`)
    .set('Content-Type', 'application/json')
    .send('{"a":');
  fail(malformed, 400, 'VALIDATION_ERROR');
});

test('AC-CLM-04-12 the timer emits one EVT-COM-09-14 per tier and resolves it on a supplement', async () => {
  const id = await claim(shop, HN);
  await step(id, { kind: 'CARRIER_REFERENCE', carrier_reference: `GHT-${runKey}` });
  await step(id, {
    kind: 'CARRIER_RESPONSE',
    outcome: 'ACCEPTED_PARTIAL',
    accepted_amount: 200_000,
  });
  await age(id, 13);
  await sweepUnpaidAlerts(db, HOURS, { limit: 100_000 });
  await sweepUnpaidAlerts(db, HOURS, { limit: 100_000 });
  const alerts = await db.claimUnpaidAlert.findMany({ where: { claim_id: id } });
  assert.deepEqual(
    alerts.map((a) => [a.merchant_id, a.aging_tier, a.resolved_at]),
    [[shop, 2, null]]
  );
  const emitted = await outboxFor(id);
  assert.equal(emitted.length, 1);
  const payload = emitted[0].payload as { payload: Record<string, unknown> };
  assert.equal(payload.payload.accepted_amount_vnd, 200_000);
  assert.equal(payload.payload.aging_tier, 2);

  await step(id, { kind: 'SUPPLEMENT' });
  await sweepUnpaidAlerts(db, HOURS, { limit: 100_000 });
  const resolved = await db.claimUnpaidAlert.findFirstOrThrow({ where: { claim_id: id } });
  assert.notEqual(resolved.resolved_at, null);
  const rows = await outboxFor(id);
  assert.equal(rows.length, 2);
  assert.equal((rows[1].payload as { is_resolution: boolean }).is_resolution, true);
});
