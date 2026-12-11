import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  CodDrillDownResponse,
  CodLedgerListResponse,
  StatementWaybillMatchResponse,
} from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { missingStatementHistory } from '../missing-statements/missing-statement-history';
import { sweepMissingStatements } from '../missing-statements/missing-statement-sweep';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let scoped: string;
let warehouseRole: string;
let otherOwner: string;
let account: string;
let otherAccount: string;
let matched: string;

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Batch B1: COD 0 on every line; fees 1000 per line = 4000.
const line = (waybill: string, day: string) =>
  `${waybill},,B1,2026-11-${day},0,1000,0,0,0,0,0,500,0,4000`;
/** One statement file per reporting day (another file hash, so a separate import). */
const csv = (day: string) =>
  [
    HEADER,
    line('mat1-one', day),
    line('MAT1-NONE', day),
    line('MAT1-TWIN', day),
    line('MAT1-OTHER', day),
  ].join('\r\n');

async function session(merchant: string, role: RoleEnum, warehouse_scopes = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Statement match fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
      carrier_account_scopes: ['*'],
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

async function shipment(code: string, accountId: string, wh = 'WH-A', deliveredAt?: Date) {
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_code: `SO-${randomUUID()}`,
      created_at: new Date(),
      recipient_name: 'Fixture',
      recipient_phone: '0900000000',
      recipient_province: 'Hà Nội',
      recipient_address: 'Fixture',
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accountId,
      tracking_code: code,
      current_status: 'DELIVERED',
      delivered_at: deliveredAt,
      declared_weight_g: 500,
    },
  });
  return row.id;
}

async function stage(token: string, content: string) {
  const res = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ carrier_account_id: account, file_name: 'match.csv', content }));
  assert.ok([200, 201].includes(res.status), `staging failed: ${res.status}`);
  return res.body.data as { id: string; status: string };
}

const check = (token: string | null, id: string, correlation = randomUUID() as string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/carrier-statements/imports/${id}/waybill-matches`)
    .set('x-correlation-id', correlation);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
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
    !parsed ||
    !parsed.protocol.startsWith('postgres') ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Statement match Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Statement match shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  scoped = await session(shop, 'ACCOUNTANT', ['WH-B']);
  warehouseRole = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  // The account belongs to WH-B, so the WH-B accountant reaches the import; the shipments sit in
  // WH-A, outside that grant (AC-MAT-01-10).
  const whB = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: 'WH-B',
      name: 'Warehouse B',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      warehouse_id: whB.id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
      environment: 'sandbox',
    },
  });
  account = row.id;
  const second = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      warehouse_id: whB.id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
      environment: 'sandbox',
    },
  });
  otherAccount = second.id;
  matched = await shipment(' Mat1-One\t', account);
  await shipment('MAT1-TWIN', account);
  await shipment('mat1-twin ', account);
  await shipment('MAT1-OTHER', otherAccount);
});

after(async () => {
  try {
    if (db) {
      const fixtureShops = { in: [shop, other] };
      await db.$transaction(async (tx) => {
        // The source import FK is NO ACTION. Drop fixture batches (and their lines) first.
        await tx.settlementBatch.deleteMany({ where: { merchant_id: fixtureShops } });
        await tx.merchant.deleteMany({ where: { id: fixtureShops } });
      });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

const results = (id: string) =>
  db.waybillMatchResult.findMany({
    where: { import_id: id, merchant_id: shop },
    orderBy: { row_number: 'asc' },
  });

test('AC-MAT-01-07 an accountant matches a staged statement once; one result per line', async () => {
  const { id, status } = await stage(owner, csv('30'));
  assert.equal(status, 'STAGED');
  const correlation = randomUUID();
  const res = await check(accountant, id, correlation);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data, meta } = res.body as StatementWaybillMatchResponse;
  assert.equal(meta.correlation_id, correlation);
  assert.equal(data.import_id, id);
  assert.equal(data.carrier_account_id, account);
  assert.equal(data.normalization_version, 1);
  assert.equal(data.line_count, 4);
  assert.deepEqual(data.counts, { MATCHED: 1, NO_MATCH: 2, AMBIGUOUS: 1 });
  const rows = await results(id);
  assert.deepEqual(
    rows.map((r) => [r.row_number, r.waybill, r.status, r.reason, r.shipment_id, r.rule]),
    [
      [1, 'MAT1-ONE', 'MATCHED', null, matched, 'PRIMARY_EXACT'],
      [2, 'MAT1-NONE', 'NO_MATCH', 'NO_SOURCE_ORDER_ID', null, 'PRIMARY_EXACT'],
      [3, 'MAT1-TWIN', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null, 'PRIMARY_EXACT'],
      // The same code on another account of the shop is never a candidate.
      [4, 'MAT1-OTHER', 'NO_MATCH', 'NO_SOURCE_ORDER_ID', null, 'PRIMARY_EXACT'],
    ]
  );
  assert.ok(rows.every((r) => r.normalization_version === 1));
  const audit = await db.auditLog.findFirstOrThrow({
    where: {
      merchant_id: shop,
      entity_id: id,
      action: 'carrier_statement_import.waybills_matched',
    },
  });
  assert.equal(audit.reason, `correlation_id:${correlation}`);
  assert.equal(/MAT1|[0-9a-f]{8}-/i.test(JSON.stringify(audit.new_value)), false);
});

test('AC-MAT-01-08 a second and a concurrent run return the stored results, never duplicates', async () => {
  const { id } = await stage(owner, csv('29'));
  const [a, b] = await Promise.all([check(owner, id), check(accountant, id)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.deepEqual(a.body.data, b.body.data);
  const again = await check(owner, id);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.data, a.body.data, 'the stored results come back unchanged');
  assert.equal((await results(id)).length, 4);
});

test('AC-MAT-01-09 BLOCKED, foreign, unknown, malformed ids and a body are refused', async () => {
  const blocked = await stage(owner, csv('28').replace(/,0,4000/g, ',1,4000'));
  assert.equal(blocked.status, 'BLOCKED');
  denied(await check(owner, blocked.id), 409, 'IMPORT_NOT_STAGED');
  const staged = await stage(owner, csv('27'));
  denied(await check(otherOwner, staged.id), 404, 'RESOURCE_NOT_FOUND');
  denied(await check(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await check(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  denied(await check(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await check(owner, staged.id).set('Content-Type', 'application/json').send('{}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  assert.equal((await results(staged.id)).length, 0);
});

test('AC-MAT-01-10 out-of-scope matches, a missing permission and no session store nothing', async () => {
  const { id } = await stage(owner, csv('26'));
  denied(await check(scoped, id), 403, 'FORBIDDEN');
  denied(await check(warehouseRole, id), 403, 'FORBIDDEN');
  denied(await check(null, id), 401, 'UNAUTHENTICATED');
  assert.equal((await results(id)).length, 0);
  assert.equal((await check(owner, id)).status, 201, 'the owner sees every warehouse');
});

test('AC-MAT-01-11 the normalized waybill expression index exists after migration', async () => {
  const rows = await db.$queryRaw<{ indexdef: string }[]>`
    SELECT indexdef FROM pg_indexes
    WHERE tablename = 'shipments' AND indexname = 'shipments_merchant_account_normalized_waybill_idx'`;
  assert.equal(rows.length, 1);
  // Postgres deparses the expression with extra parentheses: upper((btrim((tracking_code)::text, ...
  assert.match(rows[0].indexdef, /upper\(\(?btrim\(\(?tracking_code\)?/);
});

const singleLineCsv = (waybill: string, day: string) =>
  [HEADER, `${waybill},,B1,2026-11-${day},0,1000,0,0,0,0,0,500,0,1000`].join('\r\n');

async function waitForHistoryCount(merchantId: string, shipmentId: string, expected: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const entries = await missingStatementHistory(db, merchantId, shipmentId);
    if (entries.length >= expected) return entries;
    await new Promise((r) => setTimeout(r, 25));
  }
  return missingStatementHistory(db, merchantId, shipmentId);
}

test('AC-MIS-02-21 committed automatic match reevaluates tracked waybills in the matched shop and account only', async () => {
  const deliveredAt = new Date('2026-11-01T03:00:00Z');
  const tracked = await shipment('MIS02-TRACKED-1', account, 'WH-A', deliveredAt);
  const otherAcctTracked = await shipment('MIS02-OTHER-ACCT', otherAccount, 'WH-A', deliveredAt);

  await sweepMissingStatements(db, {
    now: new Date('2026-12-01T00:00:00Z'),
    scope: { merchant_id: shop },
  });
  assert.equal((await missingStatementHistory(db, shop, tracked)).length, 1);
  assert.equal((await missingStatementHistory(db, shop, otherAcctTracked)).length, 1);

  // Zero persisted MATCHED facts -> no post-commit sweep.
  const noMatchImport = await stage(owner, singleLineCsv('MIS02-UNMATCHED-1', '23'));
  const noMatchRes = await check(accountant, noMatchImport.id);
  assert.equal(noMatchRes.status, 201);
  assert.equal((noMatchRes.body as StatementWaybillMatchResponse).data.counts.MATCHED, 0);
  assert.equal((await missingStatementHistory(db, shop, tracked)).length, 1);

  // Committed MATCHED fact -> post-commit sweep appends STATEMENT_RECEIVED for the matched account only.
  const matchImport = await stage(owner, singleLineCsv('MIS02-TRACKED-1', '22'));
  const matchRes = await check(accountant, matchImport.id);
  assert.equal(matchRes.status, 201);
  assert.equal((matchRes.body as StatementWaybillMatchResponse).data.counts.MATCHED, 1);

  const entries = await waitForHistoryCount(shop, tracked, 2);
  assert.equal(entries.length, 2);
  assert.equal(entries[1].outcome, 'STATEMENT_RECEIVED');
  assert.equal(entries[1].has_statement_line, true);
  assert.deepEqual(entries[1].causes, ['DATA']);
  assert.equal((await missingStatementHistory(db, shop, otherAcctTracked)).length, 1);

  // Stored replay -> 200 and no duplicate history entry.
  const replay = await check(owner, matchImport.id);
  assert.equal(replay.status, 200);
  assert.equal((await missingStatementHistory(db, shop, tracked)).length, 2);
});

test('a promoted CSV meters only on explicit conclusion and keeps its first charge evidence', async () => {
  const tracking = `COD-LIVE-${randomUUID().slice(0, 8).toUpperCase()}`;
  const shipmentId = await shipment(tracking, account, 'WH-A', new Date('2026-11-30T03:00:00Z'));
  await db.shipment.update({ where: { id: shipmentId }, data: { cod_amount: 250_000n } });
  const content = (amount: bigint) =>
    [HEADER, `${tracking},,COD-LIVE,2026-11-30,${amount},1000,0,0,0,0,0,500,${amount},1000`].join(
      '\r\n'
    );

  const read = async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/cod-ledger?page_size=200')
      .set('Authorization', `Bearer ${owner}`)
      .expect(200);
    const row = (res.body as CodLedgerListResponse).data.find(
      (item) => item.shipment_id === shipmentId
    );
    assert.ok(row);
    return row;
  };

  const initial = await stage(owner, content(240_000n));
  assert.equal(initial.status, 'STAGED');
  const source = await db.carrierStatementImport.findFirstOrThrow({
    where: { merchant_id: shop, id: initial.id },
    select: { created_by: true, file_sha256: true },
  });
  const period = await db.auditPeriod.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      period_start: new Date('2026-11-01T00:00:00Z'),
      period_end: new Date('2026-11-30T00:00:00Z'),
      created_by: source.created_by,
    },
  });
  const promote = (id: string) =>
    request(app.getHttpServer())
      .post(`/api/v1/carrier-statements/imports/${id}/promotion`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ period_id: period.id });

  assert.equal((await read()).state, 'AWAITING_CARRIER_REPORT');
  await promote(initial.id).expect(201);
  const batch = await db.settlementBatch.findFirstOrThrow({
    where: { merchant_id: shop, period_id: period.id, source_import_id: initial.id },
  });
  const base = `/api/v1/audit-periods/${period.id}/settlement-batches/${batch.id}`;
  const inspect = () =>
    request(app.getHttpServer()).get(`${base}/conclusion`).set('Authorization', `Bearer ${owner}`);
  const conclude = (revision: string, token = owner) =>
    request(app.getHttpServer())
      .post(`${base}/conclusions/${revision}`)
      .set('Authorization', `Bearer ${token}`);
  assert.equal((await inspect().expect(200)).body.data.state, 'INCOMPLETE');
  denied(await conclude(initial.id), 409, 'MATCH_SNAPSHOT_INCOMPLETE');
  await conclude(initial.id, otherOwner).expect(404);
  const charges = () =>
    db.billableEvent.findMany({ where: { merchant_id: shop, waybill: tracking } });
  assert.equal((await charges()).length, 0);
  assert.equal((await read()).state, 'AWAITING_CARRIER_REPORT');
  const matched = await check(owner, initial.id).expect(201);
  assert.equal((matched.body as StatementWaybillMatchResponse).data.counts.MATCHED, 1);
  assert.equal((await inspect().expect(200)).body.data.state, 'READY');
  assert.equal((await charges()).length, 0);

  const short = await read();
  assert.equal(short.state, 'SHORT');
  assert.equal(short.difference_vnd, -10_000);
  assert.deepEqual(short.statement_reports, [
    { statement_id: initial.id, carrier_reported_cod_vnd: 240_000 },
  ]);
  const drill = async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/cod-ledger/${shipmentId}/drill-down`)
      .set('Authorization', `Bearer ${owner}`)
      .expect(200);
    return (res.body as CodDrillDownResponse).data;
  };
  const originalEvidence = await drill();
  assert.deepEqual(originalEvidence.summary, short);
  assert.equal(originalEvidence.rule.counted_row_count, 1);
  assert.equal(originalEvidence.source_rows.length, 1);
  assert.equal(originalEvidence.source_rows[0].counted, true);
  assert.equal(originalEvidence.source_rows[0].cod_paid_at, null);
  assert.equal(originalEvidence.source_rows[0].evidence.file_sha256, source.file_sha256.trim());

  const price = await db.billingPriceVersion.create({
    data: {
      merchant_id: shop,
      code: 'CSV-PROOF',
      unit_price_vnd: 1500,
      effective_from: new Date('2020-01-01T00:00:00Z'),
    },
  });
  const replies = await Promise.all([conclude(initial.id), conclude(initial.id)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 201]);
  assert.deepEqual(replies[0].body.data, replies[1].body.data);
  const [first] = await charges();
  assert.ok(first);
  assert.equal((await charges()).length, 1);
  const expectedLine = await db.carrierStatementImportLine.findFirstOrThrow({
    where: { merchant_id: shop, import_id: initial.id },
  });
  assert.equal(first.source_type, 'PROMOTED_IMPORT_LINE');
  assert.equal(first.source_import_line_id, expectedLine.id);
  assert.equal(first.statement_id, initial.id);
  assert.equal(first.recorded_at.toISOString(), replies[0].body.data.concluded_at);
  const usagePeriod = new Date(first.recorded_at.getTime() + 7 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 7);
  const usage = async () =>
    (
      await request(app.getHttpServer())
        .get('/api/v1/billing/usage-statement')
        .query({ period: usagePeriod, evidence_source: '1' })
        .set('Authorization', `Bearer ${owner}`)
        .expect(200)
    ).body.data;
  const billed = await usage();
  assert.equal(billed.totals.amount_vnd, 1500);
  assert.equal(billed.lines.length, 1);
  assert.equal(billed.lines[0].amount_vnd, 1500);
  assert.equal(billed.lines[0].price_version.id, price.id);
  assert.equal(billed.lines[0].evidence.source_type, 'PROMOTED_IMPORT_LINE');
  assert.equal(billed.lines[0].evidence.source_import_line_id, expectedLine.id);
  assert.equal(billed.lines[0].evidence.line_number, expectedLine.row_number);

  const correction = await stage(owner, content(250_000n));
  await check(owner, correction.id).expect(201);
  assert.deepEqual((await read()).statement_reports, short.statement_reports);
  await promote(correction.id).expect(201);
  await promote(correction.id).expect(200);
  const current = await read();
  assert.equal(current.state, 'MATCHED');
  assert.deepEqual(current.statement_reports, [
    { statement_id: correction.id, carrier_reported_cod_vnd: 250_000 },
  ]);
  assert.deepEqual((await drill()).summary, current);
  assert.equal(await db.carrierStatement.count({ where: { merchant_id: shop } }), 0);
  assert.deepEqual((await conclude(initial.id).expect(200)).body.data, replies[0].body.data);
  const later = await conclude(correction.id).expect(201);
  assert.equal(later.body.data.recorded_count, 0);
  assert.deepEqual(await charges(), [first]);
  assert.deepEqual(await usage(), billed);
  const receipts = await db.batchConclusion.findMany({
    where: { merchant_id: shop, batch_id: batch.id },
  });
  assert.equal(receipts.length, 2);
  assert.equal(
    (
      receipts.find((row) => row.import_id === initial.id)?.evidence as Array<{
        import_line_id: string;
      }>
    )[0].import_line_id,
    expectedLine.id
  );
});
