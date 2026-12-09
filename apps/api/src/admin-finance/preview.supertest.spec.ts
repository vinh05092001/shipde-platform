import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const shops = [randomUUID(), randomUUID(), randomUUID()];
const users: string[] = [];
let app: INestApplication;
let db: PrismaService;
let admin: string;
const month = '2196-12';
const endpoint = '/api/v1/admin/finance/usage-preview';
const get = (period = month, token = admin) =>
  request(app.getHttpServer())
    .get(endpoint + '?period=' + period)
    .set('Authorization', 'Bearer ' + token);
async function login(role: RoleEnum, merchant_id: string | null, scope?: string) {
  const user = await db.user.create({
    data: { merchant_id, role, status: 'active', full_name: 'Fixture', password_hash: 'unused' },
  });
  users.push(user.id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant_id, role, st: 'ACTIVE', scope },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      // Admin routes require an MFA-level session (security review 09/12 P1-1).
      auth_assurance: 'MFA',
      mfa_verified_at: new Date(),
      id: sid,
      user_id: user.id,
      merchant_id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}
before(async () => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url) throw new Error('Disposable PostgreSQL DATABASE_URL required');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication();
  await app.init();
  db = app.get(PrismaService);
  const { RbacService } = await import('../rbac/rbac.service.js');
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: shops.map((id, i) => ({
      id,
      code: id,
      name: 'Usage fixture',
      status: ['active', 'Active', 'suspended'][i],
    })),
  });
  admin = await login('PLATFORM_ADMIN', null);
});
after(async () => {
  try {
    if (db) {
      const merchant_id = { in: shops };
      await db.billingAdjustment.deleteMany({ where: { merchant_id } });
      await db.billableEvent.deleteMany({ where: { merchant_id } });
      await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.merchant.deleteMany({ where: { id: { in: shops } } });
    }
  } finally {
    await app?.close();
  }
});

test('AC1 authorize before validation and reject all client scope overrides', async () => {
  await get('bad', 'invalid').expect(401);
  for (const role of ['OWNER', 'ACCOUNTANT', 'PLATFORM_ADMIN'] as const)
    await get('bad', await login(role, shops[0])).expect(403);
  await get('bad', await login('PLATFORM_ADMIN', null, 'setup')).expect(403);
  const suspended = await login('PLATFORM_ADMIN', null);
  await db.user.update({ where: { id: users.at(-1)! }, data: { status: 'suspended' } });
  await get('bad', suspended).expect(403);
  for (const change of [
    { is_revoked: true },
    { expires_at: new Date(0) },
    { last_active_at: new Date(0) },
  ]) {
    const tok = await login('PLATFORM_ADMIN', null);
    await db.deviceSession.updateMany({ where: { user_id: users.at(-1) }, data: change });
    await get('bad', tok).expect(401);
  }
  for (const key of [
    'merchant_id',
    'shop',
    'carrier',
    'branch',
    'warehouse',
    'period',
    'page',
    'unknown',
  ])
    await get(month + '&' + key + '=x').expect(400);
  await get().set('x-shop-id', shops[2]).expect(400);
  await get('1999-01').expect(400);
});

test('AC1–5 scoped monthly ledger, replay, reconciliation, coverage and accounting separation', async () => {
  const [a, b, c] = shops;
  const accounts = new Map<string, string>();
  for (const merchant_id of shops) {
    const acc = await db.carrierAccount.create({
      data: { merchant_id, carrier_code: 'GHN', label: 'fixture', encrypted_credentials: 'unused' },
    });
    accounts.set(merchant_id, acc.id);
  }
  async function charge(merchant_id: string, at: string, waybill: string) {
    const data = {
      id: randomUUID(),
      merchant_id,
      carrier_account_id: accounts.get(merchant_id)!,
      waybill,
      shipment_id: randomUUID(),
      statement_id: randomUUID(),
      statement_row_id: randomUUID(),
      recorded_by: users[0],
      recorded_at: new Date(at),
    };
    await db.billableEvent.createMany({
      data: [data, { ...data, id: randomUUID() }],
      skipDuplicates: true,
    });
    return data.id;
  }
  const price = (merchant_id: string, at: string, unit_price_vnd: number) =>
    db.billingPriceVersion.create({
      data: {
        merchant_id,
        code: at.replaceAll(':', ''),
        unit_price_vnd,
        effective_from: new Date(at),
      },
    });
  const original = await charge(a, '2196-11-30T16:59:59.999Z', 'prior');
  await charge(a, '2196-11-30T17:00:00Z', 'same');
  await charge(b, '2196-12-31T16:59:59.999Z', 'same');
  const excluded = await charge(c, '2196-12-01T00:00:00Z', 'same');
  await db.billingAdjustment.create({
    data: {
      merchant_id: c,
      billable_event_id: excluded,
      kind: 'WAIVER',
      reason_code: 'CORRECTION',
      created_at: new Date('2196-12-05'),
      created_by: users[0],
    },
  });
  await charge(a, '2196-12-31T17:00:00Z', 'end');
  const adjust = async (kind: string, at: string) => {
    const data = {
      merchant_id: a,
      billable_event_id: original,
      kind,
      reason_code: 'CORRECTION',
      created_at: new Date(at),
      created_by: users[0],
      idempotency_key: randomUUID(),
      request_hash: 'a'.repeat(64),
    };
    await db.billingAdjustment.createMany({ data: [data, data], skipDuplicates: true });
  };
  await adjust('WAIVER', '2196-12-02');
  const read = async (period = month) => {
    const r = await get(period).expect(200);
    assert.equal(r.headers['cache-control'], 'private, no-store');
    assert.equal(r.headers.etag, undefined);
    const d = r.body.data;
    assert.deepEqual(
      Object.keys(d).sort(),
      'period timezone start_inclusive end_exclusive observed_at scope charges waivers reinstatements net_units total_lines priced_lines unpriced_lines coverage audit_capture_coverage gross_charge_vnd waiver_vnd reinstatement_vnd net_usage_vnd gross_recognized_revenue_vnd recognized_adjustments_vnd net_recognized_revenue_vnd direct_cost_vnd gross_profit_vnd'
        .split(' ')
        .sort()
    );
    for (const key of [
      'gross_recognized_revenue_vnd',
      'recognized_adjustments_vnd',
      'net_recognized_revenue_vnd',
      'direct_cost_vnd',
      'gross_profit_vnd',
    ])
      assert.deepEqual(d[key], {
        value: null,
        reason: key === 'gross_profit_vnd' ? 'INPUTS_UNAVAILABLE' : 'SOURCE_ABSENT',
      });
    return d;
  };
  let d = await read('2196-09');
  assert.deepEqual([d.coverage, d.net_usage_vnd], ['EMPTY', 0]);
  d = await read();
  assert.deepEqual([d.coverage, d.unpriced_lines, d.net_usage_vnd], ['UNPRICED', 3, null]);
  await price(a, '2196-11-01', 1000);
  await price(a, '2196-11-30T17:00:00Z', 1500);
  d = await read();
  assert.deepEqual(
    [
      d.coverage,
      d.priced_lines,
      d.unpriced_lines,
      d.gross_charge_vnd,
      d.waiver_vnd,
      d.net_usage_vnd,
    ],
    ['PARTIAL', 2, 1, null, 1000, null]
  );
  await price(b, '2196-11-30T17:00:00Z', 1500);
  await price(c, '2196-11-30T17:00:00Z', 9000);
  d = await read();
  assert.deepEqual(
    [d.gross_charge_vnd, d.waiver_vnd, d.net_usage_vnd, d.net_units],
    [3000, 1000, 2000, 1]
  );
  // Hold the adjustment table until the actual HTTP reader has established its snapshot.
  // Commit a reinstatement while its aggregate SELECT is waiting on that table.
  let pending: Promise<request.Response> | undefined;
  await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE billing_adjustments IN ACCESS EXCLUSIVE MODE`;
      pending = get().then((res) => res);
      let waiting = false;
      for (let i = 0; i < 200 && !waiting; i++) {
        const [lock] = await tx.$queryRaw<
          { waiting: boolean }[]
        >`SELECT EXISTS(SELECT FROM pg_locks WHERE relation='billing_adjustments'::regclass AND NOT granted) AS waiting`;
        waiting = lock.waiting;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(waiting);
      await tx.billingAdjustment.create({
        data: {
          merchant_id: a,
          billable_event_id: original,
          kind: 'REINSTATEMENT',
          reason_code: 'CORRECTION',
          created_at: new Date('2196-12-03'),
          created_by: users[0],
        },
      });
    },
    { timeout: 15000 }
  );
  assert.equal((await pending)!.body.data.net_usage_vnd, 2000);
  d = await read();
  assert.deepEqual([d.net_usage_vnd, d.net_units, d.reinstatement_vnd], [3000, 2, 1000]);
  await db.order.create({
    data: {
      merchant_id: a,
      order_code: randomUUID(),
      created_at: new Date('2196-12-10'),
      cod_amount: 99999999n,
      recipient_name: 'Fixture',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      recipient_phone: 'fixture',
    },
  });
  const evidence = {
    merchant_id: a,
    revision: 1,
    status: 'STAGED',
    file_name: 'usage.csv',
    file_size_bytes: 1,
    file_sha256: '0'.repeat(64),
    storage_path: 'fixture/usage.csv',
    mapping_version: 1,
    normalization_version: 1,
    line_count: 1,
    error_line_count: 0,
    warning_line_count: 0,
    created_by: users[0],
  };
  const carrier = await db.carrierStatementImport.create({
    data: { ...evidence, carrier_account_id: accounts.get(a)!, batches: [] },
  });
  const line = {
    row_number: 1,
    status: 'VALID',
    raw_payload: {},
    raw_sha256: '0'.repeat(64),
    merchant_id: a,
  };
  await db.carrierStatementImportLine.create({
    data: {
      ...line,
      import_id: carrier.id,
      waybill: 'same',
      batch_ref: 'TEST',
      reported_on: new Date('2196-12-03'),
      cod_vnd: 40000n,
      fee_base_vnd: 5000n,
      fee_surcharge_vnd: 0n,
      fee_cod_vnd: 0n,
      fee_insurance_vnd: 0n,
      fee_return_vnd: 0n,
      fee_vat_vnd: 0n,
      fee_total_vnd: 5000n,
    },
  });
  const bank = await db.bankStatementImport.create({
    data: { ...evidence, duplicate_line_count: 0, candidate_line_count: 1 },
  });
  const credit = await db.bankStatementImportLine.create({
    data: {
      ...line,
      import_id: bank.id,
      transaction_id: 'TEST',
      canonical_sha256: '0'.repeat(64),
      posted_at: new Date('2196-12-04'),
      amount_vnd: 35000n,
      direction: 'CREDIT',
      is_duplicate: false,
    },
  });
  await db.bankAllocation.create({
    data: {
      merchant_id: a,
      bank_line_id: credit.id,
      carrier_account_id: accounts.get(a)!,
      batch_ref: 'TEST',
      carrier_statement_import_id: carrier.id,
      amount_vnd: 35000n,
      allocated_by: users[0],
    },
  });
  const withCod = await read();
  assert.deepEqual({ ...withCod, observed_at: d.observed_at }, d);
  const totals = [];
  for (const shop of [a, b]) {
    const token = await login('OWNER', shop);
    const r = await request(app.getHttpServer())
      .get('/api/v1/billing/usage-statement?period=' + month + '&page_size=1')
      .set('Authorization', 'Bearer ' + token)
      .expect(200);
    totals.push(r.body.data.totals);
  }
  for (const [field, other] of [
    ['net_usage_vnd', 'amount_vnd'],
    ['charges', 'charged_waybills'],
    ['waivers', 'waived'],
    ['reinstatements', 'reinstated'],
    ['net_units', 'net_units'],
  ])
    assert.equal(
      d[field],
      totals.reduce((n, t) => n + t[other], 0)
    );
  await adjust('WAIVER', '2197-02-05');
  assert.equal((await read('2197-02')).net_usage_vnd, -1000);
  await price(a, '2196-12-31T17:00:00Z', 0);
  d = await read('2197-01');
  assert.deepEqual([d.coverage, d.priced_lines, d.net_usage_vnd], ['COMPLETE', 1, 0]);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { user_id: users[0], action: 'ADMIN_FINANCE_USAGE_READ' },
    orderBy: { created_at: 'asc' },
  });
  assert.equal(audit.merchant_id, null);
  assert.deepEqual(audit.new_value, {
    period: '2196-09',
    outcome: 'SUCCESS',
    correlation_id: audit.entity_id,
  });
  const transaction = db.$transaction;
  const log = console.warn;
  const logs: string[] = [];
  try {
    db.$transaction = async () => {
      throw new Error('private-db-detail');
    };
    console.warn = (msg) => logs.push(String(msg));
    const failed = await get().set('x-correlation-id', 'untrusted-input').expect(503);
    assert.equal(failed.headers['cache-control'], 'private, no-store');
    assert.match(failed.body.meta.correlation_id, /^[0-9a-f-]{36}$/);
    assert.equal(failed.body.error.retryable, true);
    assert.equal(failed.body.data, undefined);
    assert.ok(logs.some((s) => s.includes('ADMIN_FINANCE_USAGE_READ')));
    for (const forbidden of ['private-db-detail', 'untrusted-input', ...shops])
      assert.ok(![...logs, JSON.stringify(failed.body)].join('').includes(forbidden));
  } finally {
    db.$transaction = transaction;
    console.warn = log;
  }
});
