import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';
import type { RecipientActionResponse } from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { newToken, tokenHash } from './recipient-view';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const DAY = 24 * 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
let clearLimits: () => void;
const links: Record<string, { token: string; id: string; shipment: string }> = {};

/** Three days ahead on the Vietnam calendar: inside the window whatever the test clock. */
const DATE = new Date(Date.now() + 7 * 3600 * 1000 + 3 * DAY).toISOString().slice(0, 10);
const NOTE = 'Gọi PII-NOTE-MARKER trước khi giao';

type Fixture = {
  carrier: CarrierCodeEnum;
  environment: string | null;
  status?: ShipmentStatusEnum;
  expires?: number;
  revoked?: boolean;
};

async function link(merchant: string, key: string, f: Fixture) {
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: f.carrier,
      label: `${key}-${randomUUID()}`,
      encrypted_credentials: 'x',
      environment: f.environment,
    },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0909000111',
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
      carrier_code: f.carrier,
      carrier_account_id: account.id,
      tracking_code: `TRK${randomUUID().replaceAll('-', '').toUpperCase()}`,
      current_status: f.status ?? 'OUT_FOR_DELIVERY',
    },
  });
  const token = newToken();
  const row = await db.recipientTrackingLink.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      token_hash: tokenHash(token),
      expires_at: new Date(Date.now() + (f.expires ?? DAY)),
      revoked_at: f.revoked ? new Date(Date.now() + 1000) : null,
      created_by: randomUUID(),
      // Issued two days ago, so an expired link still satisfies the expiry-after-creation CHECK.
      created_at: new Date(Date.now() - 2 * DAY),
    },
  });
  links[key] = { token, id: row.id, shipment: shipment.id };
}

const act = (token: string, body: unknown, key: string | null = randomUUID()) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/recipient-tracking/${token}/actions`)
    .set('x-correlation-id', randomUUID())
    .set('Content-Type', 'application/json');
  return (key === null ? req : req.set('Idempotency-Key', key)).send(
    typeof body === 'string' ? body : JSON.stringify(body)
  );
};
const reschedule = { type: 'RESCHEDULE', delivery_date: DATE };
const instructions = { type: 'DELIVERY_INSTRUCTIONS', instructions: NOTE };

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const rows = (key: string) =>
  db.recipientAction.findMany({
    where: { link_id: links[key].id },
    orderBy: { created_at: 'asc' },
  });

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
    throw new Error('[FAIL_CLOSED] Recipient action Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RateLimitService } = await import('../auth/rate-limit.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): path guard and strict reader before the global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  const limits = app.get(RateLimitService);
  clearLimits = () => limits.clear();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Recipient action shop' })),
  });
  // GHN sandbox: REDELIVERY and UPDATE are VERIFIED_OFFICIAL in the catalog, so both are allowed.
  await link(shop, 'ghn', { carrier: 'GHN', environment: 'sandbox' });
  // GHTK: REDELIVERY and UPDATE need partner confirmation.
  await link(shop, 'ghtk', { carrier: 'GHTK', environment: 'sandbox' });
  await link(shop, 'noenv', { carrier: 'GHN', environment: null });
  await link(shop, 'delivered', { carrier: 'GHN', environment: 'sandbox', status: 'DELIVERED' });
  await link(shop, 'expired', { carrier: 'GHN', environment: 'sandbox', expires: -1000 });
  await link(shop, 'revoked', { carrier: 'GHN', environment: 'sandbox', revoked: true });
  await link(other, 'foreign', { carrier: 'GHN', environment: 'sandbox' });
});

beforeEach(() => clearLimits?.());

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-RECIP-02-01 and 03 a reschedule is recorded once, replayed with 200, conflicts with 409', async () => {
  const key = randomUUID();
  const res = await act(links.ghn.token, reschedule, key);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  const data = (res.body as RecipientActionResponse).data;
  assert.equal(data.type, 'RESCHEDULE');
  assert.equal(data.status, 'RECORDED');
  assert.equal(data.delivery_date, DATE);
  const replay = await act(links.ghn.token, reschedule, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.data, data);
  denied(await act(links.ghn.token, instructions, key), 409, 'IDEMPOTENCY_CONFLICT');
  const stored = await rows('ghn');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].merchant_id, shop);
  assert.equal(stored[0].shipment_id, links.ghn.shipment);
  const audits = await db.auditLog.findMany({
    where: {
      merchant_id: shop,
      action: 'RECIPIENT_ACTION_RECORDED',
      entity_id: links.ghn.shipment,
    },
  });
  assert.equal(audits.length, 1);
  const text = JSON.stringify(audits);
  assert.equal(text.includes(links.ghn.token) || text.includes(tokenHash(links.ghn.token)), false);
});

test('AC-RECIP-02-01 instructions are stored for the shop but never returned or audited', async () => {
  const res = await act(links.ghn.token, instructions);
  assert.equal(res.status, 201);
  assert.doesNotMatch(JSON.stringify(res.body), /PII-NOTE-MARKER/);
  const stored = await rows('ghn');
  assert.equal(stored.at(-1)?.instructions, NOTE);
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: links.ghn.shipment },
  });
  assert.doesNotMatch(JSON.stringify(audits), /PII-NOTE-MARKER/);
});

test('AC-RECIP-02-02 a carrier capability refusal is 422 with the normalized outcome; nothing stored', async () => {
  denied(await act(links.ghtk.token, reschedule), 422, 'PARTNER_CONFIRMATION_REQUIRED');
  denied(await act(links.ghtk.token, instructions), 422, 'PARTNER_CONFIRMATION_REQUIRED');
  denied(await act(links.noenv.token, reschedule), 422, 'UNSUPPORTED');
  assert.equal((await rows('ghtk')).length + (await rows('noenv')).length, 0);
});

test('AC-RECIP-02-04 bad links are one 404; a delivered parcel is 409; bodies and keys are strict', async () => {
  for (const token of [newToken(), '%FF', links.expired.token, links.revoked.token])
    denied(await act(token, reschedule), 404, 'RESOURCE_NOT_FOUND');
  denied(await act(links.delivered.token, reschedule), 409, 'SHIPMENT_NOT_ACTIONABLE');
  denied(await act(links.ghn.token, reschedule, null), 400, 'VALIDATION_ERROR');
  denied(await act(links.ghn.token, `{"type":"RESCHEDULE","type":"X"}`), 400, 'VALIDATION_ERROR');
  denied(await act(links.ghn.token, { ...reschedule, shop_id: other }), 400, 'VALIDATION_ERROR');
  denied(
    await act(links.ghn.token, { type: 'RESCHEDULE', delivery_date: '2020-01-01' }),
    400,
    'VALIDATION_ERROR'
  );
  for (const key of ['delivered', 'expired', 'revoked']) assert.equal((await rows(key)).length, 0);
});

test('AC-RECIP-02-04 cross-tenant: a key is scoped to its link and a row to the link shop', async () => {
  const key = randomUUID();
  assert.equal((await act(links.ghn.token, reschedule, key)).status, 201);
  // The same key on another shop's link is a new action of that shop, not a replay or conflict.
  assert.equal((await act(links.foreign.token, instructions, key)).status, 201);
  const foreign = await rows('foreign');
  assert.equal(foreign.length, 1);
  assert.equal(foreign[0].merchant_id, other);
  assert.equal(foreign[0].shipment_id, links.foreign.shipment);
  assert.equal(
    await db.recipientAction.count({
      where: { merchant_id: shop, shipment_id: links.foreign.shipment },
    }),
    0
  );
});
