import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { BankExactMatchRunResponse } from '@shipde/contracts';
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
const REF_A = `BAT-${run}-A`;
const REF_SHARED = `BAT-${run}-S`;
const CARRIER_HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const carrierLine = (waybill: string, ref: string) =>
  `${waybill},,${ref},2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,28600`;
const BANK_HEADER = 'transaction_id,posted_at,amount_vnd,direction,transfer_reference';
const bankLine = (n: number, direction: string, ref: string) =>
  `FT${run}${n},2026-12-01T09:00:00+07:00,121400,${direction},${ref}`;

async function session(merchant: string, role: RoleEnum, accountScopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Bank match fixture',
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

const match = (token: string | null, importId: string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/bank-statements/imports/${importId}/exact-matches`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const links = () =>
  db.bankReferenceMatch.findMany({
    where: { merchant_id: shop },
    orderBy: { transaction_id: 'asc' },
  });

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
    throw new Error('[FAIL_CLOSED] Bank match Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Bank match shop' })),
  });
  const account = (label: string) =>
    db.carrierAccount.create({
      data: {
        merchant_id: shop,
        carrier_code: 'GHN',
        label: `${label}-${run}`,
        encrypted_credentials: 'fixture',
        environment: 'sandbox',
      },
    });
  accountA = (await account('A')).id;
  accountB = (await account('B')).id;
  owner = await session(shop, 'OWNER');
  scopedAccountant = await session(shop, 'ACCOUNTANT', [accountB]);
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  await carrierStatement(accountA, [carrierLine('GHA1', REF_A), carrierLine('GHA2', REF_SHARED)]);
  await carrierStatement(accountB, [carrierLine('GHB1', REF_SHARED)]);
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

test('AC-BNK-01-01/02/03 exact references match once; ambiguous and near references do not', async () => {
  const statement = await bankStatement([
    bankLine(1, 'CREDIT', REF_A),
    bankLine(2, 'CREDIT', REF_SHARED),
    bankLine(3, 'CREDIT', REF_A.toLowerCase()),
    bankLine(4, 'DEBIT', REF_A),
    bankLine(5, 'CREDIT', ''),
  ]);
  const res = await match(owner, statement.id);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data } = res.body as BankExactMatchRunResponse;
  assert.deepEqual(
    { ...data, outcomes: data.outcomes.map((o) => [o.row_number, o.outcome, o.batch]) },
    {
      import_id: statement.id,
      match_kind: 'EXACT_REFERENCE',
      eligible_count: 3,
      matched_count: 1,
      already_matched_count: 0,
      unlinked_count: 0,
      ambiguous_count: 1,
      no_match_count: 1,
      outcomes: [
        [
          1,
          'MATCHED',
          {
            carrier_account_id: accountA,
            carrier_statement_import_id: data.outcomes[0].batch!.carrier_statement_import_id,
            batch_ref: REF_A,
          },
        ],
        [2, 'AMBIGUOUS', null],
        [3, 'NO_MATCH', null],
      ],
      outcomes_truncated: false,
    }
  );
  const stored = await links();
  assert.deepEqual(
    stored.map((l) => [l.transaction_id, l.carrier_account_id, l.batch_ref, l.match_kind]),
    [[`FT${run}1`, accountA, REF_A, 'EXACT_REFERENCE']]
  );
  // A re-run creates no second link; each run writes one masked audit row.
  const again = await match(owner, statement.id);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.matched_count, 0);
  assert.equal(again.body.data.already_matched_count, 1);
  assert.equal((await links()).length, 1);
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'bank_reference_match.exact_run' },
  });
  assert.equal(audits.length, 2);
  for (const secret of [REF_A, `FT${run}1`]) assert.ok(!JSON.stringify(audits).includes(secret));
});

test('AC-BNK-01-04 a caller outside the batch account scope gets NO_MATCH and no link', async () => {
  const statement = await bankStatement([bankLine(6, 'CREDIT', REF_A)]);
  const res = await match(scopedAccountant, statement.id);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcomes[0].outcome, 'NO_MATCH');
  assert.equal(
    await db.bankReferenceMatch.count({
      where: { merchant_id: shop, transaction_id: `FT${run}6` },
    }),
    0
  );
});

test('AC-BNK-01-05 denials, foreign and malformed ids, blocked imports and bodies are refused', async () => {
  const statement = await bankStatement([bankLine(7, 'CREDIT', REF_A)]);
  denied(await match(null, statement.id), 401, 'UNAUTHENTICATED');
  denied(await match(warehouse, statement.id), 403, 'FORBIDDEN');
  denied(await match(otherOwner, statement.id), 404, 'RESOURCE_NOT_FOUND');
  denied(await match(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await match(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await match(owner, statement.id)
    .set('Content-Type', 'application/json')
    .send('{"x":1}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  // A decimal-zero length with a charset the JSON parser refuses is body-free: it reaches the route.
  const zero = match(warehouse, statement.id)
    .set('Content-Length', '00')
    .set('Content-Type', 'application/json; charset=iso-8859-1');
  denied(await zero, 403, 'FORBIDDEN');
  const blocked = await bankStatement([`FT${run}8,2026-12-01T09:00:00+07:00,1.5,CREDIT,${REF_A}`]);
  assert.equal(blocked.status, 'BLOCKED');
  denied(await match(owner, blocked.id), 409, 'IMPORT_NOT_STAGED');
  assert.equal(
    await db.bankReferenceMatch.count({
      where: { merchant_id: shop, transaction_id: { in: [`FT${run}7`, `FT${run}8`] } },
    }),
    0
  );
});
