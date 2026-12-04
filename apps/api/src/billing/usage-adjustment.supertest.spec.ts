import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { BillingAdjustmentResponse, UsageStatementResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
const tokens: Record<string, string> = {};
const sids: Record<string, string> = {};
const events: Record<string, string> = {};
let rowIds: string[] = [];

async function session(merchant: string, role: RoleEnum, warehouses = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Usage fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: warehouses,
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
  sids[token] = sid;
  return token;
}

/** One shop's account, statement with `lines` rows, and one billable event per given instant. */
async function ledger(merchant: string, recorded: Record<string, string>) {
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: 'usage',
      encrypted_credentials: 'x',
    },
  });
  const statement = await db.carrierStatement.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: account.id,
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-12-31'),
      checksum: randomUUID().replaceAll('-', ''),
      file_storage_key: 'fixture/usage',
      status: 'CLOSED',
    },
  });
  for (const [key, at] of Object.entries(recorded)) {
    const row = await db.statementRow.create({
      data: {
        statement_id: statement.id,
        line_number: rowIds.length + 1,
        tracking_code: key,
        fee_type: 'FREIGHT',
        raw_data: {},
      },
    });
    if (merchant === shop) rowIds.push(row.id);
    const event = await db.billableEvent.create({
      data: {
        merchant_id: merchant,
        carrier_account_id: account.id,
        waybill: `USG${randomUUID().replaceAll('-', '').toUpperCase()}`,
        shipment_id: randomUUID(),
        statement_id: statement.id,
        statement_row_id: row.id,
        recorded_by: randomUUID(),
        recorded_at: new Date(at),
      },
    });
    events[key] = event.id;
  }
}

const post = (token: string | null, key: string | null, payload: unknown) => {
  let req = request(app.getHttpServer())
    .post('/api/v1/billing/adjustments')
    .set('x-correlation-id', randomUUID());
  if (token !== null) req = req.set('Authorization', `Bearer ${token}`);
  if (key !== null) req = req.set('Idempotency-Key', key);
  return typeof payload === 'string'
    ? req.set('Content-Type', 'application/json').send(payload)
    : req.send(payload as object);
};
const data = (res: request.Response) => (res.body as BillingAdjustmentResponse).data;
const key = () => `adj-${randomUUID()}`;
const waive = (id: string) => ({
  billable_event_id: id,
  kind: 'WAIVER',
  reason_code: 'AUDIT_REVERSED',
});
const reinstate = (id: string) => ({
  billable_event_id: id,
  kind: 'REINSTATEMENT',
  reason_code: 'CORRECTION',
});

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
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
    throw new Error('[FAIL_CLOSED] Usage adjustment Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Usage shop' })),
  });
  tokens.owner = await session(shop, 'OWNER');
  tokens.accountant = await session(shop, 'ACCOUNTANT');
  tokens.scoped = await session(shop, 'ACCOUNTANT', ['WH-A']);
  tokens.warehouse = await session(shop, 'WAREHOUSE');
  tokens.other = await session(other, 'OWNER');
  await ledger(shop, { waived: '2026-12-02T03:00:00.000Z', race: '2026-12-03T03:00:00.000Z' });
  await ledger(other, { foreign: '2026-12-10T00:00:00.000Z' });
});

after(async () => {
  try {
    if (db) {
      // Adjustments, then events: both foreign keys are NO ACTION by design.
      const merchant_id = { in: [shop, other] };
      await db.billingAdjustment.deleteMany({ where: { merchant_id } });
      await db.billableEvent.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-BIL-02-05 finance waives then reinstates a charge; both are audited and on the statement', async () => {
  const first = await post(tokens.accountant, key(), waive(events.waived));
  assert.equal(first.status, 201);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.deepEqual([data(first).units, data(first).charge_net_units], [-1, 0]);
  const second = await post(tokens.owner, key(), reinstate(events.waived));
  assert.equal(second.status, 201);
  assert.equal(data(second).charge_net_units, 1);
  const statement = await request(app.getHttpServer())
    .get('/api/v1/billing/usage-statement?period=2026-12')
    .set('Authorization', `Bearer ${tokens.owner}`);
  const lines = (statement.body as UsageStatementResponse).data.lines.filter(
    (l) => l.billable_event_id === events.waived
  );
  assert.deepEqual(
    lines.map((l) => [l.kind, l.units]),
    [
      ['CHARGE', 1],
      ['WAIVER', -1],
      ['REINSTATEMENT', 1],
    ]
  );
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'BILLING_ADJUSTED', entity_id: events.waived },
  });
  assert.equal(audits.length, 2);
  assert.doesNotMatch(JSON.stringify(audits), /adj-|request_hash/);
});

test('AC-BIL-02-06 the net-units guard refuses a second waiver and a reinstatement of a billed charge', async () => {
  denied(await post(tokens.owner, key(), reinstate(events.race)), 409, 'INVALID_STATE_TRANSITION');
  const pair = await Promise.all([
    post(tokens.owner, key(), waive(events.race)),
    post(tokens.accountant, key(), waive(events.race)),
  ]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  denied(await post(tokens.owner, key(), waive(events.race)), 409, 'INVALID_STATE_TRANSITION');
  assert.equal(
    await db.billingAdjustment.count({
      where: { merchant_id: shop, billable_event_id: events.race },
    }),
    1
  );
});

test('AC-BIL-02-07 the same key replays; another request with it conflicts; a missing key is 400', async () => {
  const k = key();
  const reasoned = { ...reinstate(events.race) };
  const first = await post(tokens.owner, k, reasoned);
  assert.equal(first.status, 201);
  const replay = await post(tokens.owner, k, reasoned);
  assert.equal(replay.status, 200);
  assert.deepEqual(data(replay), data(first));
  denied(
    await post(tokens.owner, k, { ...reasoned, reason_code: 'AUDIT_REVERSED' }),
    409,
    'IDEMPOTENCY_CONFLICT'
  );
  const missing = await post(tokens.owner, null, waive(events.race));
  denied(missing, 400, 'VALIDATION_ERROR');
  assert.equal(missing.body.error.fields[0].field, 'Idempotency-Key');
  assert.equal(
    await db.auditLog.count({ where: { merchant_id: shop, entity_id: events.race } }),
    2
  );
});

test('AC-BIL-02-08 scoped, unpermitted and other-shop requests are refused', async () => {
  denied(await post(tokens.warehouse, key(), { kind: 'REFUND' }), 403, 'FORBIDDEN');
  denied(await post(tokens.scoped, key(), waive(events.waived)), 403, 'FORBIDDEN');
  denied(await post(tokens.other, key(), waive(events.waived)), 404, 'RESOURCE_NOT_FOUND');
  denied(await post(tokens.owner, key(), waive(events.foreign)), 404, 'RESOURCE_NOT_FOUND');
  denied(await post(null, key(), waive(events.waived)), 401, 'UNAUTHENTICATED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: sids[ended], merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await post(ended, key(), waive(events.waived));
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});

test('AC-BIL-02-09 a bad body is named without echo; malformed JSON 400; oversized 413', async () => {
  const bad = await post(tokens.owner, key(), {
    billable_event_id: 'not-a-uuid',
    kind: 'REFUND',
    reason_code: 'GOODWILL',
  });
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    bad.body.error.fields.map((f: { field: string }) => f.field),
    ['billable_event_id', 'kind', 'reason_code']
  );
  assert.doesNotMatch(JSON.stringify(bad.body), /not-a-uuid|REFUND/);
  denied(await post(tokens.owner, key(), '{"kind":'), 400, 'VALIDATION_ERROR');
  denied(
    await post(tokens.owner, key(), '{"kind":"WAIVER","kind":"REINSTATEMENT"}'),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await post(tokens.owner, key(), JSON.stringify({ pad: 'x'.repeat(2048) })),
    413,
    'PAYLOAD_TOO_LARGE'
  );
});
