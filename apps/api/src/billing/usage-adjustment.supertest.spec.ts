import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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
const admins: string[] = [];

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

/** An active, shopless PLATFORM_ADMIN whose session passed MFA (review-0912 P1-1 requires it). */
async function adminSession(status = 'active', mfa = true) {
  const user = await db.user.create({
    data: {
      full_name: 'Platform operator fixture',
      email: `ops-${randomUUID()}@shipde.test`,
      password_hash: 'fixture',
      role: 'PLATFORM_ADMIN',
      status,
    },
  });
  admins.push(user.id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, role: 'PLATFORM_ADMIN', st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: user.id,
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      device_id: 'web-session',
      status: 'ACTIVE',
      last_active_at: new Date(),
      expires_at: new Date(Date.now() + 3600 * 1000),
      auth_assurance: mfa ? 'MFA' : 'PASSWORD',
      mfa_verified_at: mfa ? new Date() : null,
    },
  });
  sids[token] = sid;
  return { token, userId: user.id };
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

const post = (
  token: string | null,
  key: string | null,
  payload: unknown,
  path = `/api/v1/admin/shops/${shop}/billing/adjustments`
) => {
  let req = request(app.getHttpServer()).post(path).set('x-correlation-id', randomUUID());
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
  note: 'Carrier reversed the audit outcome',
});
const reinstate = (id: string) => ({
  billable_event_id: id,
  kind: 'REINSTATEMENT',
  reason_code: 'CORRECTION',
  note: 'Charge restored after operator review',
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
  const admin = await adminSession();
  tokens.admin = admin.token;
  tokens.adminId = admin.userId;
  tokens.admin2 = (await adminSession()).token;
  tokens.suspendedAdmin = (await adminSession('suspended')).token;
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
      await db.auditLog.deleteMany({ where: { user_id: { in: admins } } });
      await db.deviceSession.deleteMany({ where: { user_id: { in: admins } } });
      await db.user.deleteMany({ where: { id: { in: admins } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-BIL-02-05 a platform admin waives then reinstates a charge; both are audited and on the statement', async () => {
  const first = await post(tokens.admin, key(), waive(events.waived));
  assert.equal(first.status, 201);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.deepEqual([data(first).units, data(first).charge_net_units], [-1, 0]);
  assert.equal(data(first).created_by, tokens.adminId);
  const second = await post(tokens.admin2, key(), reinstate(events.waived));
  assert.equal(second.status, 201);
  assert.equal(data(second).charge_net_units, 1);
  // The shop still reads its own statement, with both adjustments on it.
  const statement = await request(app.getHttpServer())
    .get('/api/v1/billing/usage-statement?period=2026-12')
    .set('Authorization', `Bearer ${tokens.owner}`);
  assert.equal(statement.status, 200);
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
    orderBy: { created_at: 'asc' },
  });
  assert.equal(audits.length, 2);
  assert.equal(audits[0].user_id, tokens.adminId);
  assert.equal(audits[0].reason, 'Carrier reversed the audit outcome');
  assert.equal((audits[0].new_value as { actor_role?: string }).actor_role, 'PLATFORM_ADMIN');
  assert.doesNotMatch(JSON.stringify(audits), /adj-|request_hash/);
});

test('AC-BIL-02-06 the net-units guard refuses a second waiver and a reinstatement of a billed charge', async () => {
  denied(await post(tokens.admin, key(), reinstate(events.race)), 409, 'INVALID_STATE_TRANSITION');
  const pair = await Promise.all([
    post(tokens.admin, key(), waive(events.race)),
    post(tokens.admin2, key(), waive(events.race)),
  ]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  denied(await post(tokens.admin, key(), waive(events.race)), 409, 'INVALID_STATE_TRANSITION');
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
  const first = await post(tokens.admin, k, reasoned);
  assert.equal(first.status, 201);
  const replay = await post(tokens.admin, k, reasoned);
  assert.equal(replay.status, 200);
  assert.deepEqual(data(replay), data(first));
  denied(
    await post(tokens.admin, k, { ...reasoned, reason_code: 'AUDIT_REVERSED' }),
    409,
    'IDEMPOTENCY_CONFLICT'
  );
  denied(
    await post(tokens.admin, k, { ...reasoned, note: 'A different explanation' }),
    409,
    'IDEMPOTENCY_CONFLICT'
  );
  const missing = await post(tokens.admin, null, waive(events.race));
  denied(missing, 400, 'VALIDATION_ERROR');
  assert.equal(missing.body.error.fields[0].field, 'Idempotency-Key');
  assert.equal(
    await db.auditLog.count({ where: { merchant_id: shop, entity_id: events.race } }),
    2
  );
});

test('AC-BIL-02-08 review-0912 P1-4: shop sessions can no longer adjust their own bill', async () => {
  // The shop route is gone: every shop role, the Owner included, gets 404 and nothing is written.
  for (const token of [tokens.owner, tokens.accountant])
    assert.equal(
      (await post(token, key(), waive(events.waived), '/api/v1/billing/adjustments')).status,
      404
    );
  // The admin route refuses shop sessions, a suspended admin and no or revoked sessions.
  denied(await post(tokens.owner, key(), waive(events.waived)), 403, 'FORBIDDEN');
  denied(await post(tokens.accountant, key(), { kind: 'REFUND' }), 403, 'FORBIDDEN');
  denied(await post(tokens.suspendedAdmin, key(), waive(events.waived)), 403, 'FORBIDDEN');
  denied(await post(null, key(), waive(events.waived)), 401, 'SESSION_INVALID');
  const ended = await adminSession();
  await db.deviceSession.updateMany({
    where: { id: sids[ended.token] },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  denied(await post(ended.token, key(), waive(events.waived)), 401, 'SESSION_INVALID');
  // Review 6c4a P1: a password-only platform-admin session can neither waive nor reinstate.
  const weak = await adminSession('active', false);
  denied(await post(weak.token, key(), waive(events.waived)), 403, 'MFA_REQUIRED');
  denied(await post(weak.token, key(), reinstate(events.waived)), 403, 'MFA_REQUIRED');
  assert.equal(await db.billingAdjustment.count({ where: { created_by: weak.userId } }), 0);
  // Cross-tenant: another shop's charge under this shop's path is 404.
  denied(await post(tokens.admin, key(), waive(events.foreign)), 404, 'RESOURCE_NOT_FOUND');
  denied(
    await post(
      tokens.admin,
      key(),
      waive(events.waived),
      `/api/v1/admin/shops/${other}/billing/adjustments`
    ),
    404,
    'RESOURCE_NOT_FOUND'
  );
  assert.equal(await db.billingAdjustment.count({ where: { merchant_id: other } }), 0);
  assert.equal(await db.auditLog.count({ where: { merchant_id: other } }), 0);
});

test('AC-BIL-02-09 a bad body is named without echo; malformed JSON 400; oversized 413', async () => {
  const bad = await post(tokens.admin, key(), {
    billable_event_id: 'not-a-uuid',
    kind: 'REFUND',
    reason_code: 'REFUND',
    note: 'short',
  });
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    bad.body.error.fields.map((f: { field: string }) => f.field),
    ['billable_event_id', 'kind', 'reason_code', 'note']
  );
  assert.doesNotMatch(JSON.stringify(bad.body), /not-a-uuid|REFUND|short/);
  // Review 6c4a P1: a note carrying a bearer token is refused and never reaches the audit log.
  const leaked = await post(tokens.admin, key(), {
    ...waive(events.waived),
    note: 'Shop pasted Authorization: Bearer eyJleak.secret.value in the ticket',
  });
  denied(leaked, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    leaked.body.error.fields.map((f: { field: string }) => f.field),
    ['note']
  );
  assert.doesNotMatch(JSON.stringify(leaked.body), /eyJleak/);
  const audited = await db.auditLog.findMany({ where: { merchant_id: shop } });
  assert.doesNotMatch(JSON.stringify(audited), /eyJleak/);
  // Review 6c4a P2: five astral characters are five code points, below the ten-character minimum.
  denied(
    await post(tokens.admin, key(), { ...waive(events.waived), note: '\u{1F600}'.repeat(5) }),
    400,
    'VALIDATION_ERROR'
  );
  denied(await post(tokens.admin, key(), '{"kind":'), 400, 'VALIDATION_ERROR');
  denied(
    await post(tokens.admin, key(), '{"kind":"WAIVER","kind":"REINSTATEMENT"}'),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await post(tokens.admin, key(), JSON.stringify({ pad: 'x'.repeat(4096) })),
    413,
    'PAYLOAD_TOO_LARGE'
  );
});
