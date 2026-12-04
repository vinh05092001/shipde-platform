import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ClaimEvidenceChecklistResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HOUR = 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseUser: string;
let otherOwner: string;
const ids: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Claim evidence fixture',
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
      city: 'Fixture',
      address_json: {},
    },
  });
  return row.id;
}

/** A shipment stored at `wh` with a DRAFT claim on it; returns the claim id. */
async function claim(merchant: string, key: string, wh: string | null) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  ids[`${key}:account`] = account.id;
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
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
  ids[`${key}:shipment`] = shipment.id;
  const row = await db.claim.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      claim_type: 'DAMAGED',
      deadline_at: new Date(Date.now() + 72 * HOUR),
    },
  });
  ids[key] = row.id;
  return shipment;
}

async function attachment(merchant: string, entity_id: string, status = 'ACTIVE') {
  const row = await db.attachment.create({
    data: {
      merchant_id: merchant,
      file_name: 'SECRET-FILE-NAME.png',
      file_size: BigInt(10),
      mime_type: 'image/png',
      checksum_sha256: 'a'.repeat(64),
      storage_key: `fixture/${randomUUID()}`,
      storage_bucket: 'fixture',
      entity_type: 'RETURN',
      entity_id,
      uploaded_by: 'fixture',
      status,
    },
  });
  return row.id;
}

/** The full evidence set for the `full` claim: return, uploads, delivery event and statement. */
async function evidence(merchant: string, shipment: { id: string; tracking_code: string }) {
  const ret = await db.returnRecord.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      tracking_code: shipment.tracking_code,
      received_at: new Date(Date.now() - 2 * HOUR),
      evidence_urls: ['https://storage.invalid/SECRET-URL.png'],
    },
  });
  ids.return = ret.id;
  ids.byId = await attachment(merchant, ret.id);
  ids.byCode = await attachment(merchant, shipment.tracking_code);
  ids.deleted = await attachment(merchant, ret.id, 'DELETED');
  const event = await db.shipmentEvent.create({
    data: {
      shipment_id: shipment.id,
      raw_status: 'raw-DELIVERED',
      normalized_status: 'DELIVERED',
      occurred_at: new Date(Date.now() - 30 * HOUR),
      source: 'WEBHOOK',
    },
  });
  ids.event = event.id;
  const statement = await db.carrierStatement.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: ids['full:account'],
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-11-30'),
      checksum: randomUUID().replaceAll('-', ''),
      file_storage_key: `fixture/${randomUUID()}`,
    },
  });
  const row = await db.statementRow.create({
    data: {
      statement_id: statement.id,
      line_number: 1,
      tracking_code: shipment.tracking_code,
      fee_type: 'SHIPPING',
      raw_data: {},
      matched_shipment_id: shipment.id,
    },
  });
  ids.statementRow = row.id;
}

const read = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/claims/${id}/evidence`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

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
    previousUrl?.trim() ||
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
    throw new Error('[FAIL_CLOSED] Claim evidence Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): path and body guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Claim evidence shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds claim:verify_submit; this one is granted the first warehouse only.
  scoped = (await session(shop, 'ACCOUNTANT', [granted])).token;
  // WAREHOUSE does not hold claim:verify_submit.
  warehouseUser = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await evidence(shop, await claim(shop, 'full', grantedCode));
  await claim(shop, 'empty', granted);
  await claim(shop, 'elsewhere', hidden);
  await claim(other, 'foreign', null);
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

test('AC-CLM-02-01 the owner gets every stored source under its code, ids and times only', async () => {
  const res = await read(owner, ids.full);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.doesNotMatch(res.text, /SECRET-FILE-NAME|SECRET-URL|storage_key/);
  const body = res.body as ClaimEvidenceChecklistResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.ok(Date.parse(body.meta.evaluated_at) > 0);
  assert.equal(body.data.claim_id, ids.full);
  assert.equal(body.data.available_count, 3);
  const item = (code: string) => body.data.items.find((i) => i.code === code)!;
  assert.deepEqual(
    item('RETURN_RECEIPT_PHOTO')
      .sources.map((s) => `${s.kind}:${s.ref_id}`)
      .sort(),
    [
      `RETURN_ATTACHMENT:${ids.byCode}`,
      `RETURN_ATTACHMENT:${ids.byId}`,
      `RETURN_RECORD:${ids.return}`,
    ].sort()
  );
  assert.deepEqual(
    item('DELIVERY_PROOF').sources.map((s) => s.ref_id),
    [ids.event]
  );
  assert.deepEqual(
    item('CARRIER_STATEMENT').sources.map((s) => s.ref_id),
    [ids.statementRow]
  );
  assert.equal(item('INVOICE').available, false);
});

test('AC-CLM-02-02 a claim with nothing stored lists all seven codes as unavailable', async () => {
  const body = (await read(owner, ids.empty)).body as ClaimEvidenceChecklistResponse;
  assert.equal(body.data.items.length, 7);
  assert.equal(body.data.available_count, 0);
});

test('AC-CLM-02-04 scope and tenant: out-of-scope, foreign and unknown ids are the same 404', async () => {
  assert.equal((await read(scoped, ids.full)).status, 200);
  denied(await read(scoped, ids.elsewhere), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await read(owner, ids.elsewhere)).status, 200);
  denied(await read(otherOwner, ids.full), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, ids.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await read(otherOwner, ids.foreign)).status, 200);
});

test('AC-CLM-02-05 no session, no permission or a revoked session are refused', async () => {
  denied(await read(null, ids.full), 401, 'UNAUTHENTICATED');
  denied(await read(warehouseUser, ids.full), 403, 'FORBIDDEN');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token, ids.full);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});

test('AC-CLM-02-06 an undecodable id is the canonical 404 and a body is a canonical 400', async () => {
  const res = await read(owner, '%FF');
  denied(res, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(res.text, /%FF|\\xff/i);
  denied(await read(null, '%FF'), 401, 'UNAUTHENTICATED');
  const withBody = await read(owner, ids.full)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
});

/** A GHN DAMAGED claim policy version of `merchant`, open-ended from 2020-01-01. */
async function policy(merchant: string, version: number, evidence: string[], status = 'APPROVED') {
  // claim_policy_versions_review_consistency_check: review metadata must match the status.
  const submitted = status !== 'DRAFT';
  const reviewed = status === 'APPROVED' || status === 'REJECTED';
  const row = await db.claimPolicyVersion.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      claim_category: 'DAMAGED',
      version,
      status,
      trigger_event: 'DELIVERED',
      deadline_days: 30,
      evidence_requirements: evidence,
      source_reference: 'Fixture policy',
      effective_from: new Date('2020-01-01T00:00:00Z'),
      created_by: randomUUID(),
      submitted_by: submitted ? randomUUID() : null,
      submitted_at: submitted ? new Date() : null,
      reviewed_by: reviewed ? randomUUID() : null,
      reviewed_at: reviewed ? new Date() : null,
      review_note: status === 'REJECTED' ? 'Fixture rejection' : null,
    },
  });
  return row.id;
}

test('AC-CLM-02-07…09 the approved policy in force marks required codes and gives the verdict', async () => {
  const completeness = async (id: string) =>
    ((await read(owner, id)).body as ClaimEvidenceChecklistResponse).data.completeness;
  // AC-08: no approved policy of this shop yet; another shop's and a draft never apply (AC-09).
  await policy(other, 1, ['DELIVERY_PROOF']);
  await policy(shop, 1, ['INVOICE'], 'DRAFT');
  const none = await completeness(ids.full);
  assert.equal(none.verdict, 'UNKNOWN');
  assert.equal(none.reason, 'NO_APPROVED_POLICY');
  assert.equal(none.policy, null);
  // AC-07: an approved version requiring two codes the full claim holds.
  const approved = await policy(shop, 2, ['CARRIER_STATEMENT', 'DELIVERY_PROOF']);
  const res = await read(owner, ids.full);
  const body = res.body as ClaimEvidenceChecklistResponse;
  assert.equal(body.data.completeness.verdict, 'COMPLETE');
  assert.equal(body.data.completeness.policy?.id, approved);
  assert.equal(body.data.completeness.policy?.version, 2);
  assert.doesNotMatch(res.text, /Fixture policy/);
  assert.deepEqual(
    body.data.items.filter((i) => i.required).map((i) => i.code),
    ['DELIVERY_PROOF', 'CARRIER_STATEMENT']
  );
  const empty = await completeness(ids.empty);
  assert.equal(empty.verdict, 'INCOMPLETE');
  assert.deepEqual(empty.missing, ['DELIVERY_PROOF', 'CARRIER_STATEMENT']);
  // AC-08: a second approved version over the same day is a conflict, never a guess.
  await policy(shop, 3, ['INVOICE']);
  const conflict = await completeness(ids.full);
  assert.equal(conflict.verdict, 'UNKNOWN');
  assert.equal(conflict.reason, 'POLICY_CONFLICT');
});
