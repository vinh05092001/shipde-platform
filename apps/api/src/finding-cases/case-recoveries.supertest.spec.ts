import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { FindingCaseRecoveriesResponse, FindingCaseResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { lockMerchantWarehouses } from '../warehouses/warehouse-canonical';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string, otherOwner: string, noAllocate: string;
let account: string;
const findings: Record<string, string> = {};
/** Bank line ids by transaction id, per shop. */
const lines: Record<string, string> = {};

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

// Per-run references and transaction ids keep this suite independent of other runs.
const run = randomUUID().slice(0, 8).toUpperCase();
const REF = `REC-${run}-A`;
const CARRIER_HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Net transfer 150000 - 28600 = 121400 VND for the batch.
const carrierLine = (waybill: string, ref: string) =>
  `${waybill},,${ref},2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,28600`;
const BANK_HEADER = 'transaction_id,posted_at,amount_vnd,direction,transfer_reference';
const bankLine = (n: number, amount: string, posted = '2026-12-01T09:00:00+07:00') =>
  `FR${run}${n},${posted},${amount},CREDIT,CK HOAN TIEN`;
const line = (n: number) => lines[`FR${run}${n}`];

async function session(
  merchant: string,
  role: RoleEnum,
  custom_role_id?: string,
  warehouse_scopes = ['*']
): Promise<{ token: string; sid: string }> {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Case recovery fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
      carrier_account_scopes: ['*'],
      custom_role_id,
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
  const at = { contact_name: 'F', contact_phone: '0', address_line: 'F', district: 'F', city: 'F' };
  const row = await db.warehouse.create({
    data: { merchant_id: merchant, code, name: code, ...at, address_json: {} },
  });
  return row.id;
}

/** A shipment and one D1 finding on it, stored at warehouse `ref`. */
async function finding(merchant: string, key: string, ref: string) {
  const carrier = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: `${key}-${randomUUID()}`,
      encrypted_credentials: 'x',
    },
  });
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
  const tracking_code = `CAR${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: carrier.id,
      tracking_code,
      warehouse_id: ref,
      current_status: 'DELIVERED',
    },
  });
  const row = await db.discrepancy.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      tracking_code,
      warehouse_id: ref,
      type: 'D1_WEIGHT',
      amount: 125000n,
    },
  });
  findings[key] = row.id;
}

const postJson = (path: string, token: string, payload: object, key?: string) => {
  const req = request(app.getHttpServer())
    .post(path)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json');
  if (key) req.set('Idempotency-Key', key);
  return req.send(JSON.stringify(payload));
};

async function bankStatement(token: string, merchant: string, rows: string[]) {
  const content = Buffer.from([BANK_HEADER, ...rows].join('\r\n'), 'utf8').toString('base64');
  const res = await postJson('/api/v1/bank-statements/imports', token, {
    file_name: 'bank-recoveries.csv',
    content_base64: content,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, 'STAGED');
  const stored = await db.bankStatementImportLine.findMany({
    where: { import_id: res.body.data.id, merchant_id: merchant },
    select: { id: true, transaction_id: true },
  });
  for (const l of stored) if (l.transaction_id) lines[l.transaction_id] = l.id;
}

const recover = (token: string, key: string, body: object) =>
  request(app.getHttpServer())
    .post(`/api/v1/findings/${findings[key]}/case/recoveries`)
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(body));
const installment = (n: number, amount_vnd: number) => ({ bank_line_id: line(n), amount_vnd });
const listOf = (token: string, key: string) =>
  request(app.getHttpServer())
    .get(`/api/v1/findings/${findings[key]}/case/recoveries`)
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${token}`);
const money = (key: string, body: object) =>
  request(app.getHttpServer())
    .patch(`/api/v1/findings/${findings[key]}/case/money`)
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(body));
const move = (key: string, from: string, to: string) =>
  postJson(`/api/v1/findings/${findings[key]}/case/transitions`, owner, { from, to });
const allocate = (n: number, amount_vnd: number) =>
  postJson(
    '/api/v1/bank-allocations',
    owner,
    {
      bank_line_id: line(n),
      carrier_account_id: account,
      batch_ref: REF,
      amount_vnd,
    },
    randomUUID()
  );

/** Opens the case, records the accepted amount through the API and sets ACCEPTED_UNPAID. */
async function accepted(key: string, accepted_vnd: number) {
  assert.equal(
    (
      await request(app.getHttpServer())
        .post(`/api/v1/findings/${findings[key]}/case`)
        .set('Authorization', `Bearer ${owner}`)
    ).status,
    201
  );
  assert.equal((await money(key, { accepted_vnd })).status, 200);
  await db.findingCase.updateMany({
    where: { merchant_id: shop, discrepancy_id: findings[key] },
    data: { status: 'ACCEPTED_UNPAID' },
  });
}

const caseOf = (key: string) =>
  db.findingCase
    .findFirstOrThrow({ where: { merchant_id: shop, discrepancy_id: findings[key] } })
    .then((r) => [r.status, r.accepted_vnd, r.received_vnd]);
const installments = (key: string) =>
  db.findingCaseRecovery.count({
    where: { merchant_id: shop, finding_case: { discrepancy_id: findings[key] } },
  });
async function audits(key: string) {
  const rows = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'finding_case.recovery_recorded' },
    orderBy: { created_at: 'asc' },
  });
  return rows.filter((r) => (r.new_value as { finding_id?: string }).finding_id === findings[key]);
}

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
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Case recovery Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024, 64 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Case recovery shop' })),
  });
  const granted = await warehouse(shop, `WH-R-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  // D18: audit and decision grants, but not reconciliation:allocate_bank_receipt.
  const role = await db.role.create({
    data: {
      merchant_id: shop,
      name: `No allocate ${randomUUID()}`,
      permissions: {
        create: ['reconciliation:run_review_audit', 'claim:verify_submit'].map((code) => ({
          permission: { connect: { code } },
        })),
      },
    },
  });
  noAllocate = (await session(shop, 'ACCOUNTANT', role.id)).token;
  account = (
    await db.carrierAccount.create({
      data: {
        merchant_id: shop,
        carrier_code: 'GHN',
        label: `REC-${run}`,
        encrypted_credentials: 'fixture',
        environment: 'sandbox',
      },
    })
  ).id;
  const file = {
    carrier_account_id: account,
    file_name: 'carrier.csv',
    content: [CARRIER_HEADER, carrierLine(`REC${run}1`, REF)].join('\r\n'),
  };
  assert.equal((await postJson('/api/v1/carrier-statements/imports', owner, file)).status, 201);
  // Line 2 was received a day before line 1, so it is listed first although recorded second.
  await bankStatement(owner, shop, [
    bankLine(1, '60000'),
    bankLine(2, '40000', '2026-11-30T09:00:00+07:00'),
    bankLine(3, '100000'),
    bankLine(4, '50000'),
  ]);
  await bankStatement(otherOwner, other, [bankLine(9, '100000')]);
  for (const key of ['walk', 'spent', 'pages']) await finding(shop, key, granted);
  await accepted('walk', 100000);
  await accepted('spent', 100000);
});

after(async () => {
  try {
    // Installments RESTRICT the deletion of their bank lines, so they go before the shops.
    if (db) {
      await db.findingCaseRecovery.deleteMany({ where: { merchant_id: { in: [shop, other] } } });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-CAS-03-13/14/18/19 two installments recover the case, replay, read, freeze and close', async () => {
  const first = await recover(owner, 'walk', installment(1, 60000));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.headers.etag, undefined);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.equal(first.body.meta.correlation_id, first.headers['x-correlation-id']);
  const one = (first.body as FindingCaseRecoveriesResponse).data;
  assert.deepEqual([one.case.status, one.case.received_vnd], ['PARTIALLY_RECOVERED', 60000]);
  assert.deepEqual(
    one.recoveries.map((r) => [r.bank_line_id, r.amount_vnd]),
    [[line(1), 60000]]
  );
  assert.deepEqual(await caseOf('walk'), ['PARTIALLY_RECOVERED', 100000n, 60000n]);
  // AC-CAS-03-14: the same line and amount is a replay; another amount is RECOVERY_EXISTS.
  const replay = await recover(owner, 'walk', installment(1, 60000));
  assert.equal(replay.status, 200);
  assert.deepEqual((replay.body as FindingCaseRecoveriesResponse).data, one);
  denied(await recover(owner, 'walk', installment(1, 50000)), 409, 'RECOVERY_EXISTS');
  assert.equal(await installments('walk'), 1);
  assert.equal((await audits('walk')).length, 1);
  // AC-CAS-03-18: the accepted amount is frozen once an installment exists; unchanged still passes.
  denied(await money('walk', { accepted_vnd: 120000 }), 409, 'RECOVERY_STARTED');
  assert.equal((await money('walk', { accepted_vnd: 100000 })).status, 200);
  // The case is still PARTIALLY_RECOVERED, so a close that claims RECOVERED_FULL meets a changed state.
  denied(await move('walk', 'RECOVERED_FULL', 'CLOSED_RECOVERED'), 409, 'CASE_STATE_CHANGED');
  const second = await recover(owner, 'walk', installment(2, 40000));
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const two = (second.body as FindingCaseRecoveriesResponse).data;
  assert.deepEqual([two.case.status, two.case.received_vnd], ['RECOVERED_FULL', 100000]);
  assert.deepEqual(await caseOf('walk'), ['RECOVERED_FULL', 100000n, 100000n]);
  // AC-CAS-03-19: oldest received first, whatever the recording order.
  const list = await listOf(owner, 'walk');
  assert.equal(list.status, 200);
  assert.equal(list.headers.etag, undefined);
  assert.equal(list.headers['cache-control'], 'private, no-store');
  const read = (list.body as FindingCaseRecoveriesResponse).data;
  assert.deepEqual(
    read.recoveries.map((r) => [r.bank_line_id, r.amount_vnd]),
    [
      [line(2), 40000],
      [line(1), 60000],
    ]
  );
  assert.ok(read.recoveries[0].received_at < read.recoveries[1].received_at);
  assert.deepEqual(read, two);
  const rows = await audits('walk');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].old_value, {
    finding_id: findings.walk,
    status: 'ACCEPTED_UNPAID',
    received_vnd: null,
  });
  assert.deepEqual(rows[1].old_value, {
    finding_id: findings.walk,
    status: 'PARTIALLY_RECOVERED',
    received_vnd: 60000,
  });
  assert.deepEqual(rows[1].new_value, {
    finding_id: findings.walk,
    status: 'RECOVERED_FULL',
    received_vnd: 100000,
    recovery_id: read.recoveries[0].id,
    bank_line_id: line(2),
    amount_vnd: 40000,
  });
  // D21: no bank transaction id or reference reaches the audit row.
  assert.doesNotMatch(JSON.stringify(rows), new RegExp(`FR${run}|HOAN TIEN`));
  // D17: RECOVERED_FULL closes once the totals match.
  const closed = await move('walk', 'RECOVERED_FULL', 'CLOSED_RECOVERED');
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal((closed.body as FindingCaseResponse).data.status, 'CLOSED_RECOVERED');
  denied(await recover(owner, 'walk', installment(3, 1)), 409, 'CASE_NOT_RECOVERABLE');
  assert.equal(await installments('walk'), 2);
});

test('AC-CAS-03-15 a bank line is never overspent by installments and allocations together', async () => {
  const allocated = await allocate(3, 70000);
  assert.equal(allocated.status, 201, JSON.stringify(allocated.body));
  denied(await recover(owner, 'spent', installment(3, 30001)), 409, 'LINE_AMOUNT_EXCEEDED');
  assert.equal(await installments('spent'), 0);
  const rest = await recover(owner, 'spent', installment(3, 30000));
  assert.equal(rest.status, 201, JSON.stringify(rest.body));
  const onFour = await recover(owner, 'spent', installment(4, 50000));
  assert.equal(onFour.status, 201, JSON.stringify(onFour.body));
  assert.deepEqual(await caseOf('spent'), ['PARTIALLY_RECOVERED', 100000n, 80000n]);
  // The FEAT-BNK-03 allocation counts the installments already on the line.
  denied(await allocate(4, 1), 409, 'LINE_OVER_ALLOCATED');
  // Line 3 already carries this account and batch's allocation, so another amount on that link is a conflicting replay.
  denied(await allocate(3, 1), 409, 'ALLOCATION_EXISTS');
  assert.equal(
    await db.bankAllocation.count({
      where: { merchant_id: shop, bank_line_id: { in: [line(3), line(4)] } },
    }),
    1
  );
  // The case total may not pass the accepted amount either.
  await bankStatement(owner, shop, [bankLine(5, '100000')]);
  denied(await recover(owner, 'spent', installment(5, 20001)), 409, 'RECOVERY_EXCEEDS_ACCEPTED');
  assert.equal(await installments('spent'), 2);
  assert.equal((await audits('spent')).length, 2);
});

test('AC-CAS-03-16 another shop line, a missing line and no allocate permission', async () => {
  const before = await caseOf('spent');
  const foreign = await recover(owner, 'spent', installment(9, 1000));
  denied(foreign, 404, 'RESOURCE_NOT_FOUND');
  assert.equal(foreign.body.error.fields[0].field, 'bank_line_id');
  const missing = await recover(owner, 'spent', { bank_line_id: randomUUID(), amount_vnd: 1000 });
  denied(missing, 404, 'RESOURCE_NOT_FOUND');
  denied(await recover(noAllocate, 'spent', installment(5, 1000)), 403, 'FORBIDDEN');
  // Another shop's owner does not see this shop's finding.
  denied(await recover(otherOwner, 'spent', installment(9, 1000)), 404, 'RESOURCE_NOT_FOUND');
  assert.deepEqual(await caseOf('spent'), before);
  assert.equal(await installments('spent'), 2);
  assert.equal(
    await db.findingCaseRecovery.count({ where: { merchant_id: other } }),
    0,
    'nothing written for the other shop'
  );
  // Reading needs the audit grant only.
  const read = await listOf(noAllocate, 'spent');
  assert.equal(read.status, 200);
  assert.equal((read.body as FindingCaseRecoveriesResponse).data.recoveries.length, 2);
  denied(await listOf(otherOwner, 'spent'), 404, 'RESOURCE_NOT_FOUND');
});

test('AC-CAS-03-13/14/19 the 501st installment reconciles in POST, GET and replay', async () => {
  await accepted('pages', 502);
  const row = await db.findingCase.findFirstOrThrow({
    where: { merchant_id: shop, discrepancy_id: findings.pages },
  });
  const seed = Array.from({ length: 500 }, (_, i) => ({ n: i + 100, id: randomUUID() }));
  await bankStatement(owner, shop, [
    ...seed.map(({ n }) => bankLine(n, '1')),
    bankLine(600, '2', '2026-11-30T09:00:00+07:00'),
  ]);
  await db.$transaction([
    db.findingCaseRecovery.createMany({
      data: seed.map(({ id, n }) => ({
        id,
        case_id: row.id,
        merchant_id: shop,
        bank_line_id: line(n),
        received_at: new Date('2026-12-01T09:00:00+07:00'),
        amount_vnd: 1n,
        recorded_by: row.opened_by,
      })),
    }),
    db.findingCase.update({
      where: { id: row.id, merchant_id: shop },
      data: { received_vnd: 500n, status: 'PARTIALLY_RECOVERED' },
    }),
  ]);
  const payment = installment(600, 2);
  const post = await recover(owner, 'pages', payment).expect(201);
  const get = await listOf(owner, 'pages').expect(200);
  const replay = await recover(owner, 'pages', payment).expect(200);
  const view = (post.body as FindingCaseRecoveriesResponse).data;
  assert.deepEqual(get.body.data, view);
  assert.deepEqual(replay.body.data, view);
  assert.equal(view.recoveries.length, 501);
  assert.equal(view.recoveries[0].bank_line_id, payment.bank_line_id);
  assert.deepEqual(
    view.recoveries.slice(1).map((r) => r.id),
    seed.map((r) => r.id).sort()
  );
  assert.equal(view.case.received_vnd, 502);
  assert.equal(view.case.status, 'RECOVERED_FULL');
  assert.equal(
    view.recoveries.reduce((total, r) => total + r.amount_vnd, 0),
    view.case.received_vnd
  );
  assert.equal((await audits('pages')).length, 1);
});

test('AC-CAS-03-16 a scoped POST waits for a warehouse rename and denies the finding', async () => {
  const grant = `GRANT-${run}`;
  const origin = `ORIGIN-${run}`;
  const id = await warehouse(shop, grant);
  const scoped = await session(shop, 'ACCOUNTANT', undefined, [grant]);
  await finding(shop, 'rename', origin);
  await accepted('rename', 1000);
  await bankStatement(owner, shop, [bankLine(6, '1000')]);
  const post = () => recover(scoped.token, 'rename', installment(6, 1));
  denied(await post(), 404, 'RESOURCE_NOT_FOUND');

  // Only the grant resolves before the rename, and only the finding resolves after it.
  const { response, waited } = await db.$transaction(async (tx) => {
    await lockMerchantWarehouses(tx, shop);
    await tx.warehouse.update({ where: { merchant_id: shop, id }, data: { code: origin } });
    let finished = false;
    const response = post().then((res) => {
      finished = true;
      return res;
    });
    for (let i = 0; i < 100 && !finished; i++) {
      const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
      if (row.waiting) return { response, waited: true };
      await delay(20);
    }
    return { response, waited: false };
  });
  denied(await response, 404, 'RESOURCE_NOT_FOUND');
  assert.ok(waited, 'the recovery must wait for the metadata writer before resolving scope');
  assert.deepEqual(await caseOf('rename'), ['ACCEPTED_UNPAID', 1000n, null]);
  assert.equal(await installments('rename'), 0);
  assert.equal((await audits('rename')).length, 0);
});
