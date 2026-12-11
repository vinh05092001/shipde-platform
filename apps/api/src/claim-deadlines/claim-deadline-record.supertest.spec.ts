import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ClaimDeadlineRecordResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const runKey = randomUUID().slice(0, 8);
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HN = `HN-${runKey}`;
const HCM = `HCM-${runKey}`;
// Delivered 2026-12-01 local; the approved version counts 30 days from DELIVERED.
const DELIVERED_AT = new Date('2026-12-01T03:00:00Z');
const DEADLINE = '2026-12-31T16:59:59.999Z';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string, scoped: string, warehouseRole: string, otherOwner: string;
let policyId: string;

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: `CLM-01 A2 ${runKey}`,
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

async function warehouse(code: string) {
  await db.warehouse.create({
    data: {
      merchant_id: shop,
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

/** A DRAFT claim on a GHN shipment at `wh`, delivered at `delivered` (no event when null). */
async function claim(
  merchant: string,
  wh: string,
  opts: { delivered?: Date | null; type?: string } = {}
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
      order_code: `CLM01-${randomUUID()}`,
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
  const delivered = opts.delivered === undefined ? DELIVERED_AT : opts.delivered;
  if (delivered) {
    // A later DELIVERED event never moves the trigger: the first one counts.
    for (const occurred_at of [delivered, new Date(delivered.getTime() + 86_400_000)])
      await db.shipmentEvent.create({
        data: {
          shipment_id: shipment.id,
          raw_status: `delivered-${occurred_at.getTime()}`,
          normalized_status: 'DELIVERED',
          occurred_at,
          source: 'WEBHOOK',
        },
      });
  }
  const row = await db.claim.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      claim_type: opts.type ?? 'LOST',
      requested_amount: BigInt(350_000),
      deadline_at: new Date('2027-06-01T00:00:00Z'),
    },
  });
  return row.id;
}

const record = (token: string | null, id: string, body?: string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/claims/${id}/deadline`)
    .set('x-correlation-id', randomUUID());
  if (token !== null) req.set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(body);
};

const fail = (res: request.Response, status: number, code: string) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
};
const audits = (entity_id: string) =>
  db.auditLog.count({ where: { entity_id, action: 'CLAIM_DEADLINE_RECORDED' } });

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
    throw new Error('[FAIL_CLOSED] Claim deadline record Supertests require a PostgreSQL URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: `CLM-01 A2 shop ${runKey}` })),
  });
  await warehouse(HN);
  await warehouse(HCM);
  owner = await session(shop, 'OWNER');
  scoped = await session(shop, 'ACCOUNTANT', [HN]);
  warehouseRole = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  const reviewed = new Date('2026-10-30T00:00:00Z');
  const policy = await db.claimPolicyVersion.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      claim_category: 'LOST',
      version: 1,
      status: 'APPROVED',
      trigger_event: 'DELIVERED',
      deadline_days: 30,
      evidence_requirements: ['PACKING_PHOTO', 'DELIVERY_PROOF'],
      source_reference: 'Fixture policy',
      effective_from: new Date('2026-01-01T00:00:00Z'),
      created_by: randomUUID(),
      submitted_by: randomUUID(),
      submitted_at: reviewed,
      reviewed_by: randomUUID(),
      reviewed_at: reviewed,
    },
  });
  policyId = policy.id;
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

test('AC-CLM-01-07 a DRAFT claim stores the deadline from its first DELIVERED event', async () => {
  const id = await claim(shop, HN);
  const res = await record(scoped, id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const body = res.body as ClaimDeadlineRecordResponse;
  assert.equal(body.meta.changed, true);
  assert.equal(body.data.claim_id, id);
  assert.equal(body.data.trigger_source, 'SHIPMENT_EVENT');
  assert.equal(body.data.deadline.deadline_at, DEADLINE);
  assert.equal(body.data.deadline.trigger_occurred_at, DELIVERED_AT.toISOString());
  assert.equal(body.data.deadline.policy.id, policyId);
  assert.equal(body.data.expired, Date.parse(DEADLINE) <= Date.parse(body.data.evaluated_at));
  const stored = await db.claim.findFirstOrThrow({ where: { id, merchant_id: shop } });
  assert.ok(stored.deadline_at);
  assert.equal(stored.deadline_at.toISOString(), DEADLINE);
  assert.equal(stored.deadline_policy_version_id, policyId);
  assert.equal(stored.deadline_trigger_event, 'DELIVERED');
  assert.equal(stored.deadline_trigger_at?.toISOString(), DELIVERED_AT.toISOString());
  assert.equal(await audits(id), 1);
  const again = await record(owner, id);
  assert.equal(again.status, 200);
  assert.equal(again.body.meta.changed, false);
  assert.equal(await audits(id), 1);
});

test('AC-CLM-01-08 an expired deadline is stored, flagged and then refuses submission', async () => {
  const id = await claim(shop, HN, { delivered: new Date('2026-01-05T03:00:00Z') });
  const res = await record(owner, id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.expired, true);
  assert.equal(res.body.data.deadline.deadline_at, '2026-02-04T16:59:59.999Z');
  const submit = await request(app.getHttpServer())
    .post(`/api/v1/claims/${id}/submit`)
    .set('Authorization', `Bearer ${owner}`)
    .set('Idempotency-Key', `clm01a2-${randomUUID()}`)
    .send({ confirm: true });
  fail(submit, 409, 'CLAIM_DEADLINE_PASSED');
});

test('AC-CLM-01-09 no recorded trigger, no approved version, or a submitted claim', async () => {
  const unrecorded = await claim(shop, HN, { delivered: null });
  fail(await record(owner, unrecorded), 409, 'CLAIM_TRIGGER_NOT_RECORDED');
  const fee = await claim(shop, HN, { type: 'FEE' });
  fail(await record(owner, fee), 422, 'RULE_NOT_APPROVED');
  const sent = await claim(shop, HN);
  await db.claim.updateMany({
    where: { id: sent, merchant_id: shop },
    data: { status: 'SUBMITTED' },
  });
  fail(await record(owner, sent), 409, 'INVALID_STATE_TRANSITION');
  for (const id of [unrecorded, fee, sent]) assert.equal(await audits(id), 0);
});

test('AC-CLM-01-10 tenant, scope, id, body and session refusals', async () => {
  const hcm = await claim(shop, HCM);
  fail(await record(otherOwner, hcm), 404, 'RESOURCE_NOT_FOUND');
  fail(await record(scoped, hcm), 404, 'RESOURCE_NOT_FOUND');
  fail(await record(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  fail(await record(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  fail(await record(null, '%FF'), 401, 'UNAUTHENTICATED');
  fail(await record(warehouseRole, hcm), 403, 'FORBIDDEN');
  // A body is refused only after the session and permission checks.
  fail(await record(null, hcm, '{"x":1}'), 401, 'UNAUTHENTICATED');
  fail(await record(warehouseRole, hcm, '{"x":1}'), 403, 'FORBIDDEN');
  const refused = await record(owner, hcm, '{"x":1}');
  fail(refused, 400, 'VALIDATION_ERROR');
  assert.deepEqual(refused.body.error.fields, [
    { field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' },
  ]);
  assert.equal(await audits(hcm), 0);
});
