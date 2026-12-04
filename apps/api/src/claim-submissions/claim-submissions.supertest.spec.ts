import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { components } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { CLAIM_SUBMIT_BODY_LIMIT } from './claim-submission-http';

type SubmitResponse = components['schemas']['ClaimSubmissionResponse'];
const runKey = randomUUID().slice(0, 8);
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HOUR = 3600 * 1000;
const HN = `HN-${runKey}`;
const HCM = `HCM-${runKey}`;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string, scoped: string, warehouseRole: string, otherOwner: string;
let revoked: { token: string; sid: string };

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: `CLM-03 ${runKey}`,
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
  await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
}

/** An APPROVED GHN claim policy version of `merchant`, open-ended from 2020-01-01 (A2, D14). */
async function policy(merchant: string, category: string, version: number, evidence: string[]) {
  await db.claimPolicyVersion.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      claim_category: category,
      version,
      status: 'APPROVED',
      trigger_event: 'DELIVERED',
      deadline_days: 30,
      evidence_requirements: evidence,
      source_reference: 'Fixture policy',
      effective_from: new Date('2020-01-01T00:00:00Z'),
      created_by: randomUUID(),
      submitted_by: randomUUID(),
      submitted_at: new Date(),
      reviewed_by: randomUUID(),
      reviewed_at: new Date(),
    },
  });
}

/**
 * A DRAFT claim on a shipment stored at `wh`; returns the claim id. By default the shipment has a
 * DELIVERED event, the DELIVERY_PROOF the shop's approved LOST policy requires (A2).
 */
async function claim(
  merchant: string,
  wh: string | null,
  opts: { deadline?: Date; amount?: bigint; type?: string; delivered?: boolean } = {}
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
      order_code: `CLM03-${randomUUID()}`,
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
  if (opts.delivered !== false)
    await db.shipmentEvent.create({
      data: {
        shipment_id: shipment.id,
        raw_status: 'raw-DELIVERED',
        normalized_status: 'DELIVERED',
        occurred_at: new Date(Date.now() - HOUR),
        source: 'WEBHOOK',
      },
    });
  const row = await db.claim.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      claim_type: opts.type ?? 'LOST',
      requested_amount: opts.amount ?? BigInt(350_000),
      deadline_at: opts.deadline ?? new Date(Date.now() + 72 * HOUR),
    },
  });
  return row.id;
}

const key = () => `clm03-${randomUUID()}`;
const submit = (
  token: string | null,
  id: string,
  idemKey: string | null = key(),
  body: object | string = { confirm: true },
  type = 'application/json'
) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/claims/${id}/submit`)
    .set('x-correlation-id', randomUUID());
  if (token !== null) req.set('Authorization', `Bearer ${token}`);
  if (idemKey !== null) req.set('Idempotency-Key', idemKey);
  if (typeof body === 'string') return req.set('Content-Type', type).send(body);
  return req.send(body);
};

const fail = (res: request.Response, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
};
const statusOf = async (id: string) =>
  (await db.claim.findFirstOrThrow({ where: { id, merchant_id: shop } })).status;
const submissions = (claim_id: string) =>
  db.claimSubmission.count({ where: { merchant_id: shop, claim_id } });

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
    throw new Error('[FAIL_CLOSED] Claim submission Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: `CLM-03 shop ${runKey}` })),
  });
  await warehouse(shop, HN);
  await warehouse(shop, HCM);
  await policy(shop, 'LOST', 1, ['DELIVERY_PROOF']);
  await policy(other, 'LOST', 1, ['DELIVERY_PROOF']);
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

test('AC-CLM-03-01 a confirmed DRAFT claim is submitted once as MANUAL_REQUIRED and audited', async () => {
  const id = await claim(shop, HN);
  const idemKey = key();
  const res = await submit(scoped, id, idemKey);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const body = res.body as SubmitResponse;
  assert.equal(body.meta.replayed, false);
  assert.equal(body.data.claim_id, id);
  assert.equal(body.data.mode, 'CONFIRMED');
  assert.equal(body.data.carrier_status, 'MANUAL_REQUIRED');
  assert.equal(await statusOf(id), 'SUBMITTED');
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_type: 'claim', entity_id: id, action: 'CLAIM_SUBMITTED' },
  });
  assert.equal(audits.length, 1);
  const value = audits[0].new_value as Record<string, unknown>;
  assert.equal(value.correlation_id, body.meta.correlation_id);
  assert.equal(value.submission_id, body.data.submission_id);
  assert.equal(value.policy_version, 1);
  assert.doesNotMatch(JSON.stringify(audits[0]), new RegExp(idemKey));
});

test('AC-CLM-03-02 replay, key conflict and concurrent duplicates never submit twice', async () => {
  const id = await claim(shop, HN);
  const idemKey = key();
  const first = await submit(owner, id, idemKey);
  const again = await submit(owner, id, idemKey);
  assert.equal(again.status, 200);
  assert.equal(again.body.meta.replayed, true);
  assert.deepEqual(again.body.data, first.body.data);
  const second = await claim(shop, HN);
  fail(await submit(owner, second, idemKey), 409, 'IDEMPOTENCY_CONFLICT');
  fail(await submit(owner, id), 409, 'CLAIM_ALREADY_SUBMITTED');
  assert.equal(await submissions(id), 1);
  assert.equal(await statusOf(second), 'DRAFT');

  const raced = await claim(shop, HN);
  const sameKey = key();
  const both = await Promise.all([submit(owner, raced, sameKey), submit(owner, raced, sameKey)]);
  assert.deepEqual(
    both.map((r) => r.status),
    [200, 200]
  );
  assert.deepEqual(both.map((r) => r.body.meta.replayed).sort(), [false, true]);
  assert.equal(await submissions(raced), 1);
});

test('AC-CLM-03-03 a non-DRAFT, expired or amountless claim is refused and unchanged', async () => {
  const expired = await claim(shop, HN, { deadline: new Date(Date.now() - HOUR) });
  fail(await submit(owner, expired), 409, 'CLAIM_DEADLINE_PASSED');
  const empty = await claim(shop, HN, { amount: BigInt(0) });
  fail(await submit(owner, empty), 409, 'CLAIM_INCOMPLETE');
  const review = await claim(shop, HN);
  await db.claim.update({ where: { id: review }, data: { status: 'IN_REVIEW' } });
  fail(await submit(owner, review), 409, 'INVALID_STATE_TRANSITION');
  for (const id of [expired, empty]) assert.equal(await statusOf(id), 'DRAFT');
  for (const id of [expired, empty, review]) assert.equal(await submissions(id), 0);
});

test('AC-CLM-03-04 out-of-scope, foreign, unknown and malformed ids give the same 404', async () => {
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
    fail(await submit(token, id), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(await statusOf(hcm), 'DRAFT');
  fail(await submit(null, '%FF'), 401, 'UNAUTHENTICATED');
});

test('AC-CLM-03-05 no session, a role without the grant and a revoked session', async () => {
  const id = await claim(shop, HN);
  assert.equal((await submit(null, id)).status, 401);
  fail(await submit(warehouseRole, id), 403, 'FORBIDDEN');
  // D1: a malformed, non-JSON, repeated-key or oversized body still meets 401/403 first.
  const big = `{"confirm":true${' '.repeat(2 * CLAIM_SUBMIT_BODY_LIMIT)}}`;
  for (const [body, type] of [
    ['x', 'text/plain'],
    ['{"confirm":true,"confirm":true}', 'application/json'],
    [big, 'application/json'],
  ]) {
    fail(await submit(null, id, key(), body, type), 401, 'UNAUTHENTICATED');
    fail(await submit(warehouseRole, id, key(), body, type), 403, 'FORBIDDEN');
  }
  await db.deviceSession.update({ where: { id: revoked.sid }, data: { status: 'REVOKED' } });
  const res = await submit(revoked.token, id);
  fail(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
  assert.equal(await statusOf(id), 'DRAFT');
});

test('AC-CLM-03-06 the confirmation body and key are strict', async () => {
  const id = await claim(shop, HN);
  fail(await submit(owner, id, null), 400, 'VALIDATION_ERROR');
  fail(await submit(owner, id, key(), {}), 400, 'VALIDATION_ERROR');
  fail(await submit(owner, id, key(), { confirm: false }), 400, 'VALIDATION_ERROR');
  fail(await submit(owner, id, key(), { confirm: true, mode: 'AUTO' }), 400, 'VALIDATION_ERROR');
  fail(await submit(owner, id, key(), '{"confirm":false,"confirm":true}'), 400, 'VALIDATION_ERROR');
  fail(await submit(owner, id, key(), '{"confirm":'), 400, 'VALIDATION_ERROR');
  const big = JSON.stringify({ confirm: true, pad: 'x'.repeat(CLAIM_SUBMIT_BODY_LIMIT) });
  fail(await submit(owner, id, key(), big), 413, 'PAYLOAD_TOO_LARGE');
  assert.equal(await statusOf(id), 'DRAFT');
  // D2: printable ASCII includes the space, so a scoped user's spaced key submits.
  const spaced = `claim submit ${runKey}`;
  const ok = await submit(scoped, id, spaced);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await submit(scoped, id, spaced)).body.meta.replayed, true);
  assert.equal(await statusOf(id), 'SUBMITTED');
});

test('AC-CLM-03-16/17 no approved policy or missing required evidence refuses; nothing is written', async () => {
  // DAMAGED: this shop has no approved DAMAGED policy (another shop's never applies).
  await policy(other, 'DAMAGED', 1, ['DELIVERY_PROOF']);
  const unruled = await claim(shop, HN, { type: 'DAMAGED' });
  const noPolicy = await submit(scoped, unruled);
  fail(noPolicy, 409, 'CLAIM_POLICY_NOT_APPROVED');
  assert.deepEqual(
    noPolicy.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
    [['policy', 'NO_APPROVED_POLICY']]
  );
  const bare = await claim(shop, HN, { delivered: false });
  const missing = await submit(scoped, bare);
  fail(missing, 409, 'CLAIM_EVIDENCE_INCOMPLETE');
  assert.deepEqual(
    missing.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
    [['evidence', 'DELIVERY_PROOF']]
  );
  for (const id of [unruled, bare]) {
    assert.equal(await statusOf(id), 'DRAFT');
    assert.equal(await submissions(id), 0);
    const audits = await db.auditLog.count({
      where: { merchant_id: shop, entity_id: id, action: 'CLAIM_SUBMITTED' },
    });
    assert.equal(audits, 0);
  }
});
