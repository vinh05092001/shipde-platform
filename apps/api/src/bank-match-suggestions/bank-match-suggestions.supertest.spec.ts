import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import type { BankMatchSuggestionListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scopedAccountant: string;
let warehouse: string;
let otherOwner: string;
let accountA: string;
let accountB: string;

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

// Per-run references and transaction ids keep this suite independent of other runs.
const run = randomUUID().slice(0, 8).toUpperCase();
const REF_A = `SUG-${run}-A`;
const REF_B = `SUG-${run}-B`;
const CARRIER_HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Net transfer 150000 - 28600 = 121400 VND, last reported on 2026-11-30.
const carrierLine = (waybill: string, ref: string) =>
  `${waybill},,${ref},2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,28600`;
const BANK_HEADER =
  'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name';
const bankLine = (n: number, amount: string, direction = 'CREDIT', ref = 'CK COD', name = '') =>
  `FT${run}${n},2026-12-01T09:00:00+07:00,${amount},${direction},${ref},${name}`;

async function session(merchant: string, role: RoleEnum, accountScopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Bank suggestion fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: accountScopes,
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

const postJson = (path: string, token: string, payload: object) =>
  request(app.getHttpServer())
    .post(path)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(payload));

async function carrierStatement(account: string, lines: string[]) {
  const content = [CARRIER_HEADER, ...lines].join('\r\n');
  const res = await postJson('/api/v1/carrier-statements/imports', owner, {
    carrier_account_id: account,
    file_name: 'carrier.csv',
    content,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, 'STAGED');
}

async function bankStatement(lines: string[]): Promise<{ id: string; status: string }> {
  const content = Buffer.from([BANK_HEADER, ...lines].join('\r\n'), 'utf8').toString('base64');
  const res = await postJson('/api/v1/bank-statements/imports', owner, {
    file_name: 'bank.csv',
    content_base64: content,
  });
  assert.equal(res.status, 201);
  return res.body.data;
}

const suggestions = (token: string | null, importId: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/bank-statements/imports/${importId}/match-suggestions`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const audits = () => db.auditLog.count({ where: { merchant_id: shop } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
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
    throw new Error('[FAIL_CLOSED] Bank suggestion Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Bank suggestion shop' })),
  });
  const account = (label: string, carrier_code: CarrierCodeEnum) =>
    db.carrierAccount.create({
      data: {
        merchant_id: shop,
        carrier_code,
        label: `${label}-${run}`,
        encrypted_credentials: 'fixture',
        environment: 'sandbox',
      },
    });
  accountA = (await account('A', 'GHN')).id;
  accountB = (await account('B', 'GHTK')).id;
  owner = await session(shop, 'OWNER');
  scopedAccountant = await session(shop, 'ACCOUNTANT', [accountB]);
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  await carrierStatement(accountA, [carrierLine('SGA1', REF_A)]);
  await carrierStatement(accountB, [carrierLine('SGB1', REF_B)]);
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

test('AC-BNK-02-01/02/03 amount, date and payer suggest batches that still need confirmation', async () => {
  const statement = await bankStatement([
    bankLine(1, '121400', 'CREDIT', 'CK COD', 'CONG TY GIAO HANG NHANH'),
    bankLine(2, '121401'),
    bankLine(3, '121400', 'CREDIT', REF_A),
    bankLine(4, '121400', 'DEBIT'),
  ]);
  const before = await audits();
  const res = await suggestions(owner, statement.id);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data } = res.body as BankMatchSuggestionListResponse;
  const view = (n: number) =>
    data.lines[n].candidates.map((c) => [
      c.carrier_account_id,
      c.batch_ref,
      c.days_after_batch,
      c.counterparty,
      c.confidence,
    ]);
  assert.equal(data.import_id, statement.id);
  assert.equal(data.requires_confirmation, true);
  assert.equal(data.eligible_line_count, 3);
  assert.equal(data.suggested_line_count, 2);
  assert.deepEqual(
    data.lines.map((l) => [l.row_number, l.transaction_id, l.amount_vnd]),
    [
      [1, `FT${run}1`, 121400],
      [3, `FT${run}3`, 121400],
    ]
  );
  assert.equal(data.lines[0].counterparty_name_masked, 'C*** T*** G*** H*** N***');
  assert.deepEqual(view(0), [
    [accountA, REF_A, 1, 'MATCH', 'HIGH'],
    [accountB, REF_B, 1, 'NO_MATCH', 'MEDIUM'],
  ]);
  // The exact reference belongs to the exact-reference match, so only the other batch is offered.
  assert.deepEqual(view(1), [[accountB, REF_B, 1, 'UNKNOWN', 'MEDIUM']]);
  assert.equal(await audits(), before, 'reading suggestions writes no feature row');
});

test('AC-BNK-02-04 a caller sees only batches of carrier accounts in scope', async () => {
  const statement = await bankStatement([bankLine(5, '121400')]);
  const res = await suggestions(scopedAccountant, statement.id);
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.data.lines[0].candidates.map(
      (c: { carrier_account_id: string }) => c.carrier_account_id
    ),
    [accountB]
  );
  assert.ok(!JSON.stringify(res.body).includes(REF_A));
});

test('AC-BNK-02-05/06 denials, foreign and malformed ids, blocked imports and bodies are refused', async () => {
  const statement = await bankStatement([bankLine(6, '121400')]);
  denied(await suggestions(null, statement.id), 401, 'UNAUTHENTICATED');
  denied(await suggestions(warehouse, statement.id), 403, 'FORBIDDEN');
  denied(await suggestions(otherOwner, statement.id), 404, 'RESOURCE_NOT_FOUND');
  denied(await suggestions(null, '%FF'), 401, 'UNAUTHENTICATED');
  denied(await suggestions(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await suggestions(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await suggestions(owner, statement.id)
    .set('Content-Type', 'application/json')
    .send('{"x":1');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const zero = await suggestions(owner, statement.id).set('Content-Length', '00');
  assert.equal(zero.status, 200);
  // Review mq3: a decimal-zero length with a charset the JSON parser refuses is still body-free.
  const zeroCharset = await suggestions(owner, statement.id)
    .set('Content-Length', '00')
    .set('Content-Type', 'application/json; charset=iso-8859-1');
  assert.equal(zeroCharset.status, 200);
  const blocked = await bankStatement([`FT${run}7,2026-12-01T09:00:00+07:00,1.5,CREDIT,X,`]);
  assert.equal(blocked.status, 'BLOCKED');
  denied(await suggestions(owner, blocked.id), 409, 'IMPORT_NOT_STAGED');
});

// FEAT-BNK-02 A2: confirm or reject a suggestion.
const decide = (token: string | null, importId: string, payload: object) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/bank-statements/imports/${importId}/match-suggestions/decisions`)
    .set('Content-Type', 'application/json');
  return (token === null ? req : req.set('Authorization', `Bearer ${token}`)).send(
    JSON.stringify(payload)
  );
};

test('AC-BNK-02-07/09 confirming links the line as SUGGESTED once; a replay writes nothing', async () => {
  const statement = await bankStatement([
    bankLine(8, '121400', 'CREDIT', 'CK COD', 'GIAO HANG NHANH'),
  ]);
  const body = {
    transaction_id: `FT${run}8`,
    carrier_account_id: accountA,
    batch_ref: REF_A,
    decision: 'CONFIRM',
  };
  const before = await audits();
  const res = await decide(owner, statement.id, body);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.body.data.replayed, false);
  const link = await db.bankReferenceMatch.findFirst({
    where: { merchant_id: shop, transaction_id: `FT${run}8` },
  });
  assert.equal(link?.match_kind, 'SUGGESTED');
  assert.equal(link?.id, res.body.data.match_id);
  assert.equal(await audits(), before + 1);
  const audit = await db.auditLog.findFirst({
    where: { merchant_id: shop, action: 'bank_reference_match.suggestion_confirmed' },
  });
  assert.ok(audit && !JSON.stringify(audit).includes(REF_A), 'audit carries ids only');
  const again = await decide(owner, statement.id, body);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.replayed, true);
  assert.equal(await audits(), before + 1);
  // The linked line is decided: no longer eligible for suggestions.
  const read = await suggestions(owner, statement.id);
  assert.equal(read.body.data.eligible_line_count, 0);
  denied(
    await decide(owner, statement.id, { ...body, carrier_account_id: accountB, batch_ref: REF_B }),
    409,
    'LINE_ALREADY_LINKED'
  );
  // FEAT-BNK-01's list reports the stored kind.
  const list = await request(app.getHttpServer())
    .get(`/api/v1/bank-reference-matches?import_id=${statement.id}`)
    .set('Authorization', `Bearer ${owner}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.items[0].match_kind, 'SUGGESTED');
});

test('AC-BNK-02-08/09 rejecting hides that candidate only; another reason is 409', async () => {
  const statement = await bankStatement([bankLine(9, '121400')]);
  const body = {
    transaction_id: `FT${run}9`,
    carrier_account_id: accountB,
    batch_ref: REF_B,
    decision: 'REJECT',
    reason_code: 'WRONG_PAYER',
  };
  const res = await decide(owner, statement.id, body);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.reason_code, 'WRONG_PAYER');
  const read = await suggestions(owner, statement.id);
  assert.deepEqual(
    read.body.data.lines[0].candidates.map((c: { batch_ref: string }) => c.batch_ref),
    [REF_A]
  );
  assert.equal((await decide(owner, statement.id, body)).body.data.replayed, true);
  denied(
    await decide(owner, statement.id, { ...body, reason_code: 'OTHER' }),
    409,
    'SUGGESTION_REJECTED'
  );
  denied(
    await decide(owner, statement.id, { ...body, batch_ref: `${REF_B}-X` }),
    409,
    'SUGGESTION_NOT_AVAILABLE'
  );
});

test('AC-BNK-02-10/11 denials, foreign shop, out-of-scope account and bodies are refused', async () => {
  const statement = await bankStatement([bankLine(10, '121400')]);
  const body = {
    transaction_id: `FT${run}10`,
    carrier_account_id: accountA,
    batch_ref: REF_A,
    decision: 'CONFIRM',
  };
  const before = await audits();
  denied(await decide(null, statement.id, body), 401, 'UNAUTHENTICATED');
  denied(await decide(warehouse, statement.id, body), 403, 'FORBIDDEN');
  denied(await decide(otherOwner, statement.id, body), 404, 'RESOURCE_NOT_FOUND');
  denied(await decide(scopedAccountant, statement.id, body), 404, 'RESOURCE_NOT_FOUND');
  denied(await decide(null, '%FF', body), 401, 'UNAUTHENTICATED');
  denied(await decide(owner, '%FF', body), 404, 'RESOURCE_NOT_FOUND');
  denied(
    await decide(owner, statement.id, { ...body, transaction_id: 'FT-UNKNOWN' }),
    404,
    'RESOURCE_NOT_FOUND'
  );
  const bad = await decide(owner, statement.id, { ...body, reason_code: 'OTHER' });
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].field, 'reason_code');
  const large = await decide(owner, statement.id, { ...body, batch_ref: 'x'.repeat(5000) });
  denied(large, 413, 'PAYLOAD_TOO_LARGE');
  assert.equal(await audits(), before);
  assert.equal(
    await db.bankReferenceMatch.count({
      where: { merchant_id: shop, transaction_id: `FT${run}10` },
    }),
    0
  );
});
