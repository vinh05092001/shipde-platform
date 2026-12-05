import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { UsageStatementResponse } from '@shipde/contracts';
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
let waiver: string;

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

const read = (token: string | null, query: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/billing/usage-statement${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const body = (res: request.Response) => res.body as UsageStatementResponse;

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
    throw new Error('[FAIL_CLOSED] Usage statement Supertests require a PostgreSQL DATABASE_URL.');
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
  // 00:00 on 1 December in Vietnam is 17:00Z on 30 November.
  await ledger(shop, {
    november: '2026-11-30T16:59:59.999Z',
    first: '2026-11-30T17:00:00.000Z',
    second: '2026-12-15T05:00:00.000Z',
    january: '2026-12-31T17:00:00.000Z',
  });
  await ledger(other, { foreign: '2026-12-10T00:00:00.000Z' });
  // December waives November's charge; the waiver repeats that charge's evidence.
  const adjustment = await db.billingAdjustment.create({
    data: {
      merchant_id: shop,
      billable_event_id: events.november,
      kind: 'WAIVER',
      reason_code: 'AUDIT_REVERSED',
      created_by: randomUUID(),
      created_at: new Date('2026-12-20T00:00:00.000Z'),
    },
  });
  waiver = adjustment.id;
  await db.billingAdjustment.create({
    data: {
      merchant_id: other,
      billable_event_id: events.foreign,
      kind: 'WAIVER',
      reason_code: 'GOODWILL',
      created_by: randomUUID(),
      created_at: new Date('2026-12-20T00:00:00.000Z'),
    },
  });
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

test('AC-BIL-02-01 the month holds its charges and adjustments, each explained', async () => {
  const res = await read(tokens.owner, '?period=2026-12');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data, meta } = body(res);
  assert.equal(data.period_start, '2026-11-30T17:00:00.000Z');
  assert.equal(data.period_end, '2026-12-31T17:00:00.000Z');
  // No price version yet (A3 adds them in its last test): every line is unpriced, never defaulted.
  assert.deepEqual(data.totals, {
    charged_waybills: 2,
    waived: 1,
    reinstated: 0,
    net_units: 1,
    amount_vnd: null,
    unpriced_lines: 3,
  });
  assert.deepEqual(
    data.lines.map((l) => [l.price_version, l.amount_vnd]),
    [
      [null, null],
      [null, null],
      [null, null],
    ]
  );
  assert.deepEqual([meta.page, meta.page_size, meta.total], [1, 50, 3]);
  assert.deepEqual(
    data.lines.map((l) => [l.kind, l.id, l.units, l.reason_code]),
    [
      ['CHARGE', events.first, 1, 'FIRST_CONCLUSIVE_AUDIT'],
      ['CHARGE', events.second, 1, 'FIRST_CONCLUSIVE_AUDIT'],
      ['WAIVER', waiver, -1, 'AUDIT_REVERSED'],
    ]
  );
  const waived = data.lines[2];
  assert.equal(waived.billable_event_id, events.november);
  assert.equal(waived.evidence.billed_at, '2026-11-30T16:59:59.999Z');
  assert.equal(waived.evidence.statement_row_id, rowIds[0]);
  assert.equal(waived.evidence.line_number, 1);
  const november = body(await read(tokens.accountant, '?period=2026-11')).data;
  assert.deepEqual(
    november.lines.map((l) => l.id),
    [events.november]
  );
});

test('AC-BIL-02-02 lines are paged; a malformed query is a 400 without echo', async () => {
  const page = body(await read(tokens.owner, '?period=2026-12&page=2&page_size=2'));
  assert.deepEqual(
    page.data.lines.map((l) => l.id),
    [waiver]
  );
  assert.equal(page.meta.total, 3);
  assert.equal(page.data.totals.net_units, 1);
  for (const query of [
    '',
    '?period=2026-13',
    '?period=2026-12&period=2026-11',
    '?period=2026-12&page=0',
  ]) {
    const res = await read(tokens.owner, query);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(res.body), /2026-13/);
  }
  const withBody = await read(tokens.owner, '?period=2026-12')
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].field, 'body');
});

test('AC-BIL-02-03 another shop sees only its own ledger; non shop-wide readers are refused', async () => {
  const foreign = body(await read(tokens.other, '?period=2026-12'));
  assert.deepEqual(foreign.data.lines.map((l) => l.billable_event_id).sort(), [
    events.foreign,
    events.foreign,
  ]);
  assert.deepEqual(foreign.data.totals, {
    charged_waybills: 1,
    waived: 1,
    reinstated: 0,
    net_units: 0,
    amount_vnd: null,
    unpriced_lines: 2,
  });
  denied(await read(tokens.scoped, '?period=2026-12'), 403, 'FORBIDDEN');
  denied(await read(tokens.warehouse, '?period=bad'), 403, 'FORBIDDEN');
  denied(await read(null, '?period=2026-12'), 401, 'UNAUTHENTICATED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: sids[ended], merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended, '?period=2026-12');
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});

test('AC-BIL-02-10/11 each line is priced by its charge version, in integer VND, per shop', async () => {
  const version = (merchant_id: string, code: string, unit_price_vnd: number, from: string) =>
    db.billingPriceVersion.create({
      data: { merchant_id, code, unit_price_vnd, effective_from: new Date(from) },
    });
  const nov = await version(shop, 'LIST-2026-11', 1000, '2026-11-01T00:00:00.000Z');
  // Effective at the very instant of the first December charge: the boundary is inclusive.
  const dec = await version(shop, 'LIST-2026-12', 1500, '2026-11-30T17:00:00.000Z');
  // Another shop's later, dearer version never prices this shop; its own charge predates it.
  await version(other, 'LIST-F', 9999, '2026-12-12T00:00:00.000Z');
  const { data } = body(await read(tokens.owner, '?period=2026-12'));
  assert.deepEqual(
    data.lines.map((l) => [l.kind, l.price_version?.code, l.amount_vnd]),
    [
      ['CHARGE', 'LIST-2026-12', 1500],
      ['CHARGE', 'LIST-2026-12', 1500],
      // The waiver returns what its November charge cost, not December's price.
      ['WAIVER', 'LIST-2026-11', -1000],
    ]
  );
  assert.deepEqual(data.lines[0].price_version, {
    id: dec.id,
    code: 'LIST-2026-12',
    unit_price_vnd: 1500,
    effective_from: '2026-11-30T17:00:00.000Z',
  });
  assert.equal(data.lines[2].price_version?.id, nov.id);
  assert.deepEqual([data.totals.amount_vnd, data.totals.unpriced_lines], [2000, 0]);
  // The total covers every page, not only the one read.
  const page = body(await read(tokens.owner, '?period=2026-12&page=2&page_size=2')).data;
  assert.deepEqual([page.lines.length, page.totals.amount_vnd], [1, 2000]);
  const november = body(await read(tokens.accountant, '?period=2026-11')).data;
  assert.deepEqual([november.lines[0].amount_vnd, november.totals.amount_vnd], [1000, 1000]);
  const foreign = body(await read(tokens.other, '?period=2026-12')).data;
  assert.deepEqual(
    foreign.lines.map((l) => [l.price_version, l.amount_vnd]),
    [
      [null, null],
      [null, null],
    ]
  );
  assert.deepEqual([foreign.totals.amount_vnd, foreign.totals.unpriced_lines], [null, 2]);
  // A published version is never rewritten (D16).
  await assert.rejects(
    db.billingPriceVersion.update({ where: { id: dec.id }, data: { unit_price_vnd: 1 } }),
    /immutable/
  );
});
