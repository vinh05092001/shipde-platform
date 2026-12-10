import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import type { BankAllocationResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const PATH = '/api/v1/bank-allocations';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string, scopedAccountant: string, warehouse: string, otherOwner: string;
let accountA: string, accountB: string;
const lines: Record<string, string> = {};
/** The session id of the last fixture session, to expire exactly that one. */
let lastSid = '';

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

// Per-run references and transaction ids keep this suite independent of other runs.
const run = randomUUID().slice(0, 8).toUpperCase();
const [REF_A, REF_A2, REF_A3, REF_B] = ['A', 'A2', 'A3', 'B'].map((k) => `ALC-${run}-${k}`);
const CARRIER_HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Net transfer 150000 - 28600 = 121400 VND per batch.
const carrierLine = (waybill: string, ref: string) =>
  `${waybill},,${ref},2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,28600`;
const BANK_HEADER = 'transaction_id,posted_at,amount_vnd,direction,transfer_reference';
const bankLine = (n: number, amount: string, direction = 'CREDIT') =>
  `FT${run}${n},2026-12-01T09:00:00+07:00,${amount},${direction},CK COD`;

async function session(merchant: string, role: RoleEnum, accountScopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Bank allocation fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: accountScopes,
    },
  });
  const sid = randomUUID();
  lastSid = sid;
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

const postJson = (path: string, token: string, payload: object) =>
  request(app.getHttpServer())
    .post(path)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(payload));

async function bankStatement(rows: string[], status: string) {
  const content = Buffer.from([BANK_HEADER, ...rows].join('\r\n'), 'utf8').toString('base64');
  const res = await postJson('/api/v1/bank-statements/imports', owner, {
    file_name: `bank-${status}.csv`,
    content_base64: content,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, status);
  const stored = await db.bankStatementImportLine.findMany({
    where: { import_id: res.body.data.id, merchant_id: shop },
    select: { id: true, transaction_id: true },
  });
  for (const l of stored) if (l.transaction_id) lines[`${status}:${l.transaction_id}`] = l.id;
}
const line = (n: number, status = 'STAGED') => lines[`${status}:FT${run}${n}`];

const allocate = (
  token: string | null,
  payload: object | string,
  contentType = 'application/json',
  key: string | null = randomUUID()
) => {
  const req = request(app.getHttpServer())
    .post(PATH)
    .set('x-correlation-id', randomUUID())
    .set('Content-Type', contentType);
  if (key !== null) req.set('Idempotency-Key', key);
  const auth = token === null ? req : req.set('Authorization', `Bearer ${token}`);
  return auth.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
};
const link = (n: number, account: string, batch_ref: string, amount_vnd: number) => ({
  bank_line_id: line(n),
  carrier_account_id: account,
  batch_ref,
  amount_vnd,
});
const allocations = () => db.bankAllocation.count({ where: { merchant_id: shop } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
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
    !parsed ||
    !parsed.protocol.startsWith('postgres') ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Bank allocation Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024, 64 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Bank allocation shop' })),
  });
  const account = async (label: string, carrier_code: CarrierCodeEnum) =>
    (
      await db.carrierAccount.create({
        data: {
          merchant_id: shop,
          carrier_code,
          label: `${label}-${run}`,
          encrypted_credentials: 'fixture',
          environment: 'sandbox',
        },
      })
    ).id;
  accountA = await account('A', 'GHN');
  accountB = await account('B', 'GHTK');
  owner = await session(shop, 'OWNER');
  scopedAccountant = await session(shop, 'ACCOUNTANT', [accountB]);
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  const carrier = async (carrier_account_id: string, rows: string[]) => {
    const content = [CARRIER_HEADER, ...rows].join('\r\n');
    const file = { carrier_account_id, file_name: 'carrier.csv', content };
    assert.equal((await postJson('/api/v1/carrier-statements/imports', owner, file)).status, 201);
  };
  await carrier(accountA, [
    carrierLine('ALA1', REF_A),
    carrierLine('ALA2', REF_A2),
    carrierLine('ALA3', REF_A3),
  ]);
  await carrier(accountB, [carrierLine('ALB1', REF_B)]);
  await bankStatement(
    [bankLine(1, '100000'), bankLine(2, '50000'), bankLine(3, '100000', 'DEBIT')],
    'STAGED'
  );
  await bankStatement([bankLine(4, '100000')], 'STAGED');
  await bankStatement([bankLine(5, '100000'), bankLine(6, '1.5')], 'BLOCKED');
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

test('AC-BNK-03-01…04 a line splits across batches, a batch takes several lines, never over', async () => {
  const key = randomUUID();
  const first = await allocate(owner, link(1, accountA, REF_A, 80_000), undefined, key);
  assert.equal(first.status, 201);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.equal(first.headers.etag, undefined);
  const { data } = first.body as BankAllocationResponse;
  assert.equal(data.transaction_id, `FT${run}1`);
  assert.deepEqual(
    [data.line_remaining_vnd, data.batch_net_vnd, data.batch_remaining_vnd],
    [20_000, 121_400, 41_400]
  );
  denied(await allocate(owner, link(2, accountA, REF_A, 41_401)), 409, 'BATCH_OVER_ALLOCATED');
  const second = await allocate(owner, link(2, accountA, REF_A, 41_400));
  assert.equal(second.status, 201);
  assert.equal(second.body.data.batch_remaining_vnd, 0);
  denied(await allocate(owner, link(1, accountA, REF_A2, 20_001)), 409, 'LINE_OVER_ALLOCATED');
  const third = await allocate(owner, link(1, accountA, REF_A2, 20_000));
  assert.equal(third.status, 201);
  assert.equal(third.body.data.line_remaining_vnd, 0);
  const rows = await db.bankAllocation.findMany({ where: { merchant_id: shop } });
  assert.deepEqual(rows.map((r) => r.amount_vnd).sort(), [20_000n, 41_400n, 80_000n]);
  const audit = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'bank_allocation.created' },
  });
  assert.equal(audit.length, 3);
  assert.doesNotMatch(JSON.stringify(audit), new RegExp(`FT${run}|ALC-${run}`));
  // AC-BNK-03-04: the same link and amount is a replay; another amount is ALLOCATION_EXISTS.
  const replay = await allocate(owner, link(1, accountA, REF_A, 80_000));
  assert.equal(replay.status, 200);
  const stored = await db.bankAllocation.findFirst({
    where: { merchant_id: shop, bank_line_id: line(1), batch_ref: REF_A },
  });
  assert.equal(replay.body.data.id, stored?.id);
  const recorded = await allocate(owner, link(1, accountA, REF_A, 80_000), undefined, key);
  assert.equal(recorded.status, 200);
  assert.deepEqual(recorded.body.data, data);
  denied(
    await allocate(owner, link(1, accountA, REF_A, 80_001), undefined, key),
    409,
    'IDEMPOTENCY_CONFLICT'
  );
  denied(await allocate(owner, link(1, accountA, REF_A, 80_001)), 409, 'ALLOCATION_EXISTS');
  assert.equal(await allocations(), 3);
});

test('AC-BNK-03-02/03 concurrent allocations from one line cannot both pass', async () => {
  const [a, b] = await Promise.all([
    allocate(owner, link(4, accountA, REF_A3, 60_000)),
    allocate(owner, link(4, accountB, REF_B, 60_000)),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const lost = a.status === 409 ? a : b;
  assert.equal(lost.body.error.code, 'LINE_OVER_ALLOCATED');
  const sum = await db.bankAllocation.aggregate({
    where: { merchant_id: shop, bank_line_id: line(4) },
    _sum: { amount_vnd: true },
  });
  assert.equal(sum._sum.amount_vnd, 60_000n);
});

test('AC-BNK-03-05 denials, other shops, scope, eligibility and session', async () => {
  const before = await allocations();
  const valid = link(2, accountB, REF_B, 1_000);
  const cases: Array<[string | null, object, number, string]> = [
    [null, valid, 401, 'UNAUTHENTICATED'],
    [warehouse, valid, 403, 'FORBIDDEN'],
    // Another shop's line and account are not found, not forbidden.
    [otherOwner, valid, 404, 'RESOURCE_NOT_FOUND'],
    [owner, link(2, accountB, `ALC-${run}-X`, 1_000), 404, 'RESOURCE_NOT_FOUND'],
    [owner, { ...valid, bank_line_id: randomUUID() }, 404, 'RESOURCE_NOT_FOUND'],
    [owner, link(3, accountB, REF_B, 1_000), 409, 'LINE_NOT_ELIGIBLE'],
    [owner, { ...valid, bank_line_id: line(5, 'BLOCKED') }, 409, 'IMPORT_NOT_STAGED'],
  ];
  for (const [token, body, status, code] of cases)
    denied(await allocate(token, body), status, code);
  const outside = await allocate(scopedAccountant, link(2, accountA, REF_A2, 1_000));
  denied(outside, 404, 'RESOURCE_NOT_FOUND');
  // D4: an out-of-scope account and an unknown reference of an in-scope account are one body.
  const unknownRef = await allocate(owner, link(2, accountB, `ALC-${run}-Y`, 1_000));
  denied(unknownRef, 404, 'RESOURCE_NOT_FOUND');
  assert.deepEqual(outside.body.error, unknownRef.body.error);
  assert.equal(outside.body.error.fields[0].field, 'carrier_account_id');
  const expired = await session(shop, 'ACCOUNTANT');
  await db.deviceSession.updateMany({
    where: { id: lastSid, merchant_id: shop },
    data: { last_active_at: new Date(Date.now() - 31 * 86_400_000) },
  });
  const gone = await allocate(expired, valid);
  denied(gone, 401, 'SESSION_INVALID');
  assert.equal(gone.body.error.next_action, 'LOGIN');
  assert.equal(await allocations(), before);
});

test('AC-BNK-03-06 malformed, inexact or oversized bodies get the canonical envelope', async () => {
  const before = await allocations();
  const ok = JSON.stringify(link(2, accountB, REF_B, 1_000));
  const noKey = await allocate(owner, ok, undefined, null);
  denied(noKey, 400, 'VALIDATION_ERROR');
  assert.equal(noKey.body.error.fields[0].field, 'Idempotency-Key');
  assert.equal(noKey.body.error.fields[0].code, 'REQUIRED');
  const inexact = await allocate(owner, ok.replace('"amount_vnd":1000', '"amount_vnd":1000.0'));
  denied(inexact, 400, 'VALIDATION_ERROR');
  assert.equal(inexact.body.error.fields[0].code, 'INVALID_AMOUNT');
  const twice = await allocate(owner, ok.replace('}', ',"amount_vnd":1}'));
  denied(twice, 400, 'VALIDATION_ERROR');
  assert.equal(twice.body.error.fields[0].code, 'INVALID_JSON');
  const large = await allocate(owner, ok.replace('}', `,"pad":"${'x'.repeat(5000)}"}`));
  denied(large, 413, 'PAYLOAD_TOO_LARGE');
  assert.equal(large.body.error.fields[0].code, 'TOO_LONG');
  // D7: the body is read only after the guards and the shop check, so a malformed or oversized
  // body cannot pre-empt a 401 or 403.
  const malformed = '{not json';
  const oversized = ok.replace('}', `,"pad":"${'x'.repeat(5000)}"}`);
  for (const text of [malformed, oversized]) {
    denied(await allocate(null, text), 401, 'UNAUTHENTICATED');
    denied(await allocate(warehouse, text), 403, 'FORBIDDEN');
  }
  const bad = await allocate(owner, malformed);
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].code, 'INVALID_JSON');
  assert.equal(await allocations(), before);
});
