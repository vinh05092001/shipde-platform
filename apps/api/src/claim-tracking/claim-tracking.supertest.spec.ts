import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ClaimStatusEnum, RoleEnum } from '@prisma/client';
import type { components } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { CLAIM_TRACKING_BODY_LIMIT } from './claim-tracking-http';

type TrackingResponse = components['schemas']['ClaimTrackingEventResponse'];
const runKey = randomUUID().slice(0, 8);
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HN = `HN-${runKey}`;
const HCM = `HCM-${runKey}`;
const REF = { kind: 'CARRIER_REFERENCE', carrier_reference: `GHN-${runKey}` };
const SUPPLEMENT = { kind: 'SUPPLEMENT' };
const PLACE = { contact_name: 'F', contact_phone: '0', address_line: 'F', district: 'F' };
const respond = (outcome: string, extra = {}) => ({ kind: 'CARRIER_RESPONSE', outcome, ...extra });
let app: NestExpressApplication;
let db: PrismaService;
let owner: string, scoped: string, warehouseRole: string, otherOwner: string;
let revoked: { token: string; sid: string };

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: `CLM-04 ${runKey}`,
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

/** A claim on a shipment stored at `wh` (SUBMITTED by default); returns the claim id. */
async function claim(
  merchant: string,
  wh: string | null,
  opts: { status?: ClaimStatusEnum; ticket?: string; accepted?: bigint } = {}
) {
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
      order_code: `CLM04-${randomUUID()}`,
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
      accepted_amount: opts.accepted ?? BigInt(0),
      carrier_ticket: opts.ticket ?? null,
      status: opts.status ?? 'SUBMITTED',
      deadline_at: new Date(Date.now() + 72 * 3600_000),
    },
  });
  return row.id;
}

const key = () => `clm04-${randomUUID()}`;
const record = (
  token: string | null,
  id: string,
  body: object | string,
  idemKey: string | null = key()
) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/claims/${id}/tracking-events`)
    .set('x-correlation-id', randomUUID());
  if (token !== null) req.set('Authorization', `Bearer ${token}`);
  if (idemKey !== null) req.set('Idempotency-Key', idemKey);
  if (typeof body === 'string') return req.set('Content-Type', 'application/json').send(body);
  return req.send(body);
};

const fail = (res: request.Response, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
};
const claimOf = (id: string) => db.claim.findFirstOrThrow({ where: { id } });
const eventsOf = (claim_id: string) => db.claimTrackingEvent.count({ where: { claim_id } });

before(async () => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Claim tracking Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: `CLM-04 shop ${runKey}` })),
  });
  for (const code of [HN, HCM])
    await db.warehouse.create({
      data: { merchant_id: shop, code, name: code, ...PLACE, city: 'F', address_json: {} },
    });
  owner = (await session(shop, 'OWNER')).token;
  scoped = (await session(shop, 'ACCOUNTANT', [HN])).token;
  warehouseRole = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  revoked = await session(shop, 'OWNER');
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

test('AC-CLM-04-01 a carrier reference moves the claim to IN_REVIEW and is audited', async () => {
  const id = await claim(shop, HN);
  const idemKey = key();
  const res = await record(scoped, id, REF, idemKey);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const body = res.body as TrackingResponse;
  const { meta, data } = body;
  assert.deepEqual(
    [meta.replayed, data.claim_status, data.carrier_reference],
    [false, 'IN_REVIEW', REF.carrier_reference]
  );
  const row = await claimOf(id);
  assert.deepEqual([row.status, row.carrier_ticket], ['IN_REVIEW', REF.carrier_reference]);
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: id, action: 'CLAIM_TRACKING_RECORDED' },
  });
  assert.equal(audits.length, 1);
  assert.equal((audits[0].new_value as Record<string, unknown>).event_id, body.data.event_id);
  assert.doesNotMatch(JSON.stringify(audits[0]), new RegExp(`${idemKey}|${REF.carrier_reference}`));
  // AC-CLM-04-01: a second, different reference on the now IN_REVIEW claim is ALREADY_SET.
  const second = { ...REF, carrier_reference: `GHN-${runKey}-2` };
  fail(await record(owner, id, second), 409, 'CLAIM_REFERENCE_ALREADY_SET');
  assert.equal((await claimOf(id)).carrier_ticket, REF.carrier_reference);
});

test('AC-CLM-04-02 responses record the carrier outcome and accepted total', async () => {
  const cases = [
    [respond('ACCEPTED_FULL'), 'ACCEPTED', 350_000],
    [respond('ACCEPTED_PARTIAL', { accepted_amount: 100_000 }), 'ACCEPTED', 100_000],
    [respond('REJECTED'), 'REJECTED', 0],
  ] as const;
  for (const [body, status, accepted] of cases) {
    const id = await claim(shop, HN, { status: 'IN_REVIEW', ticket: `T-${runKey}` });
    const res = await record(owner, id, body);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.accepted_amount, accepted);
    const row = await claimOf(id);
    assert.deepEqual([row.status, row.accepted_amount], [status, BigInt(accepted)]);
  }
  const noRef = await claim(shop, HN);
  fail(await record(owner, noRef, respond('REJECTED')), 409, 'CLAIM_REFERENCE_REQUIRED');
  const open = await claim(shop, HN, { status: 'IN_REVIEW', ticket: 'T-4' });
  const tooMuch = respond('ACCEPTED_PARTIAL', { accepted_amount: 350_000 });
  fail(await record(owner, open, tooMuch), 400, 'VALIDATION_ERROR');
  assert.equal(await eventsOf(open), 0);
});

test('AC-CLM-04-03 supplements re-file and an accepted total never decreases', async () => {
  const id = await claim(shop, HN, { status: 'ACCEPTED', ticket: 'T-5', accepted: 100_000n });
  const res = await record(owner, id, SUPPLEMENT);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await claimOf(id)).status, 'SUBMITTED');
  fail(await record(owner, id, respond('REJECTED')), 409, 'CLAIM_ACCEPTANCE_DECREASE');
  assert.equal((await claimOf(id)).accepted_amount, 100_000n);
  const draft = await claim(shop, HN, { status: 'DRAFT' });
  fail(await record(owner, draft, SUPPLEMENT), 409, 'INVALID_STATE_TRANSITION');
});

test('AC-CLM-04-04 replay, key conflict and concurrent duplicates record one step', async () => {
  const id = await claim(shop, HN);
  const idemKey = key();
  const first = await record(owner, id, REF, idemKey);
  const again = await record(owner, id, REF, idemKey);
  assert.equal(again.status, 200);
  assert.equal(again.body.meta.replayed, true);
  assert.deepEqual(again.body.data, first.body.data);
  const second = await claim(shop, HN);
  fail(await record(owner, second, REF, idemKey), 409, 'IDEMPOTENCY_CONFLICT');
  assert.equal(await eventsOf(id), 1);
  const raced = await claim(shop, HN);
  const sameKey = key();
  const both = await Promise.all([
    record(owner, raced, REF, sameKey),
    record(owner, raced, REF, sameKey),
  ]);
  const outcomes = both.map((r) => `${r.status} ${r.body.meta.replayed}`).sort();
  assert.deepEqual(outcomes, ['200 false', '200 true']);
  assert.equal(await eventsOf(raced), 1);
});

test('AC-CLM-04-05 out-of-scope, foreign, unknown and malformed ids give the same 404', async () => {
  const hcm = await claim(shop, HCM);
  const foreign = await claim(other, null);
  for (const [token, id] of [
    [scoped, hcm],
    [owner, foreign],
    [otherOwner, hcm],
    [owner, randomUUID()],
    [owner, 'not-a-uuid'],
    [owner, '%FF'],
  ] as const)
    fail(await record(token, id, REF), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await claimOf(hcm)).status, 'SUBMITTED');
  fail(await record(null, '%FF', REF), 401, 'UNAUTHENTICATED');
});

test('AC-CLM-04-06 no session, a role without the grant and a revoked session', async () => {
  const id = await claim(shop, HN);
  assert.equal((await record(null, id, REF)).status, 401);
  fail(await record(warehouseRole, id, REF), 403, 'FORBIDDEN');
  await db.deviceSession.update({ where: { id: revoked.sid }, data: { status: 'REVOKED' } });
  const res = await record(revoked.token, id, REF);
  fail(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
  assert.equal(await eventsOf(id), 0);
});

test('AC-CLM-04-07 the body and key are strict', async () => {
  const id = await claim(shop, HN, { status: 'IN_REVIEW', ticket: 'T-6' });
  fail(await record(owner, id, REF, null), 400, 'VALIDATION_ERROR');
  fail(await record(owner, id, {}), 400, 'VALIDATION_ERROR');
  fail(await record(owner, id, { kind: 'SUPPLEMENT', note: 'x' }), 400, 'VALIDATION_ERROR');
  const decimal = '{"kind":"CARRIER_RESPONSE","outcome":"ACCEPTED_PARTIAL","accepted_amount":1.0}';
  fail(await record(owner, id, decimal), 400, 'VALIDATION_ERROR');
  const dup = '{"kind":"SUPPLEMENT","kind":"SUPPLEMENT"}';
  fail(await record(owner, id, dup), 400, 'VALIDATION_ERROR');
  fail(await record(owner, id, '{"kind":'), 400, 'VALIDATION_ERROR');
  const big = JSON.stringify({ kind: 'SUPPLEMENT', pad: 'x'.repeat(CLAIM_TRACKING_BODY_LIMIT) });
  fail(await record(owner, id, big), 413, 'PAYLOAD_TOO_LARGE');
  assert.equal(await eventsOf(id), 0);
});
