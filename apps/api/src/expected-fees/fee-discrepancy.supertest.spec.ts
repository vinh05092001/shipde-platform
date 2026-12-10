import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { FeeDiscrepancyResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let noAccount: string;
let warehouseUser: string;
let otherOwner: string;
let shipmentId = '';
let waybill = '';
let accountId = '';

async function session(merchant: string, role: RoleEnum, carrier_account_scopes = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Fee discrepancy fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes,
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

const fees = (base: bigint, ret: bigint) => ({
  fee_base_vnd: base,
  fee_surcharge_vnd: 0n,
  fee_cod_vnd: 0n,
  fee_insurance_vnd: 0n,
  fee_return_vnd: ret,
  fee_vat_vnd: 2_400n,
});

async function statement(
  status: 'STAGED' | 'BLOCKED',
  revision: number,
  base: bigint,
  options: { batch?: string; tracking?: string; returnFee?: bigint } = {}
) {
  const returnFee = options.returnFee ?? 15_000n;
  const row = await db.carrierStatementImport.create({
    data: {
      merchant_id: shop,
      carrier_account_id: accountId,
      revision,
      status,
      file_name: 'fixture.csv',
      file_size_bytes: 1,
      file_sha256: randomUUID().replaceAll('-', '').padEnd(64, '0'),
      storage_path: `fixture/${randomUUID()}.csv`,
      mapping_version: 1,
      normalization_version: 1,
      line_count: 1,
      error_line_count: 0,
      warning_line_count: 0,
      batches: [],
      created_by: randomUUID(),
    },
  });
  await db.carrierStatementImportLine.create({
    data: {
      import_id: row.id,
      merchant_id: shop,
      row_number: 2,
      status: 'VALID',
      raw_payload: {},
      raw_sha256: '0'.repeat(64),
      waybill: options.tracking ?? waybill,
      batch_ref: options.batch ?? 'B1',
      reported_on: new Date('2026-12-01T00:00:00Z'),
      cod_vnd: 0n,
      ...fees(base, returnFee),
      fee_total_vnd: base + returnFee + 2_400n,
      charged_weight_g: 1200,
    },
  });
}

const read = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/shipments/${id}/fee-discrepancies`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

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
    throw new Error('[FAIL_CLOSED] Fee discrepancy Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Fee discrepancy shop' })),
  });
  const wh = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${shop.slice(0, 8)}`,
      name: 'WH',
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Hà Nội',
      address_json: {},
    },
  });
  owner = await session(shop, 'OWNER');
  // ACCOUNTANT holds both reconciliation permissions but no carrier account grant.
  noAccount = await session(shop, 'ACCOUNTANT', []);
  warehouseUser = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  const account = await db.carrierAccount.create({
    data: { merchant_id: shop, carrier_code: 'GHN', label: 'fee', encrypted_credentials: 'x' },
  });
  accountId = account.id;
  await db.rateCard.create({
    data: {
      merchant_id: shop,
      carrier_account_id: accountId,
      version: 1,
      effective_from: new Date('2020-01-01T00:00:00Z'),
      checksum: 'e'.repeat(64),
      tiers: {
        create: [
          { route_type: 'INTER_PROVINCE', weight_from_g: 0, weight_to_g: 3000, base_fee: 30_000n },
        ],
      },
    },
  });
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      order_code: `FEE-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Đà Nẵng',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  waybill = `FD${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: shop,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accountId,
      tracking_code: waybill,
      warehouse_id: wh.id,
      current_status: 'DELIVERED',
      declared_weight_g: 1200,
    },
  });
  shipmentId = shipment.id;
  await statement('STAGED', 1, 34_000n);
  // A BLOCKED import never reaches the comparison.
  await statement('BLOCKED', 4, 99_000n);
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

test('AC-AUD-03-01 the owner sees each component of the staged line against the expected fee', async () => {
  const res = await read(owner, shipmentId);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as FeeDiscrepancyResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(body.data.authoritative, false);
  assert.equal(body.data.lines.length, 1);
  assert.equal(body.data.lines[0].import_revision, 1);
  const by = Object.fromEntries(body.data.lines[0].components.map((c) => [c.component, c]));
  assert.deepEqual([by.FREIGHT.outcome, by.FREIGHT.difference_vnd], ['OVERCHARGED', 4_000]);
  assert.deepEqual([by.RETURN.outcome, by.RETURN.difference_vnd], ['OVERCHARGED', 15_000]);
  // A2 D10: no approved rate version yet, so VAT names that reason.
  assert.deepEqual([by.VAT.outcome, by.VAT.reason], ['UNVERIFIABLE', 'NO_APPROVED_RATE']);
  assert.equal(body.data.vat_rule.status, 'NO_APPROVED_RATE');
  assert.equal(body.data.suspected_overcharge_vnd, 19_000);
  assert.equal(body.data.suspected_undercharge_vnd, 0);
});

/** A rate version of the account; APPROVED rows carry the maker-checker columns (FEAT-RATE-03). */
async function rateVersion(
  service_code: string,
  status: 'DRAFT' | 'APPROVED',
  vat_rate_bps: number
) {
  const author = randomUUID();
  const review =
    status === 'APPROVED'
      ? {
          submitted_by: author,
          submitted_at: new Date(),
          reviewed_by: randomUUID(),
          reviewed_at: new Date(),
        }
      : {};
  await db.rateContractVersion.create({
    data: {
      merchant_id: shop,
      carrier_account_id: accountId,
      service_code,
      version: 1,
      status,
      effective_from: new Date('2020-01-01T00:00:00Z'),
      source_reference: 'Fee discrepancy fixture',
      weight_rounding_step_g: 500,
      vat_rate_bps,
      prices_include_vat: false,
      vat_rounding: 'HALF_UP',
      created_by: author,
      ...review,
    },
  });
}

const vatOf = async () => {
  const res = await read(owner, shipmentId);
  assert.equal(res.status, 200);
  const body = res.body as FeeDiscrepancyResponse;
  return {
    rule: body.data.vat_rule,
    vat: body.data.lines[0].components.find((c) => c.component === 'VAT'),
  };
};

test('AC-AUD-03-06/07 VAT is checked against the approved version covering the shipment', async () => {
  // A draft never applies.
  await rateVersion('EXPRESS', 'DRAFT', 1000);
  assert.equal((await vatOf()).rule.status, 'NO_APPROVED_RATE');
  // 8 % of the line's 49,000 non-VAT charges is 3,920; the carrier charged 2,400.
  await rateVersion('STANDARD', 'APPROVED', 800);
  const applied = await vatOf();
  assert.deepEqual(applied.rule, {
    status: 'APPLIED',
    vat_rate_bps: 800,
    prices_include_vat: false,
    vat_rounding: 'HALF_UP',
  });
  assert.deepEqual(
    [applied.vat?.expected_vnd, applied.vat?.difference_vnd, applied.vat?.outcome],
    [3_920, -1_520, 'UNDERCHARGED']
  );
  // A second approved service with other VAT terms: Ship Dễ never picks one.
  await rateVersion('ECONOMY', 'APPROVED', 1000);
  const ambiguous = await vatOf();
  assert.equal(ambiguous.rule.status, 'RATE_VERSION_AMBIGUOUS');
  assert.deepEqual(
    [ambiguous.vat?.outcome, ambiguous.vat?.reason],
    ['UNVERIFIABLE', 'RATE_VERSION_AMBIGUOUS']
  );
});

test('AC-AUD-03-04 account grant, tenant and unknown ids give the same audited 404', async () => {
  denied(await read(noAccount, shipmentId), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(otherOwner, shipmentId), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'FEE_DISCREPANCY_READ_DENIED', entity_id: shipmentId },
    select: { new_value: true },
  });
  // The request carried a client UUID X-Correlation-ID; the audit keeps no correlation value.
  assert.deepEqual(audits, [{ new_value: { correlation_id: null } }]);
});

test('AC-AUD-03-05 no session, no permission or a body are refused', async () => {
  denied(await read(null, shipmentId), 401, 'UNAUTHENTICATED');
  denied(await read(warehouseUser, shipmentId), 403, 'FORBIDDEN');
  const withBody = await read(owner, shipmentId)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
});

test('only the latest staged version per batch contributes; history remains readable', async () => {
  await db.carrierStatementImportLine.updateMany({
    where: {
      merchant_id: shop,
      waybill,
      import: { merchant_id: shop, carrier_account_id: accountId, revision: 1 },
    },
    data: { fee_base_vnd: 40_000n, fee_return_vnd: 0n, fee_total_vnd: 42_400n },
  });
  await statement('STAGED', 2, 35_000n, { returnFee: 0n });

  async function report() {
    const response = await read(owner, shipmentId);
    assert.equal(response.status, 200);
    return (response.body as FeeDiscrepancyResponse).data;
  }
  const compared = await report();
  assert.deepEqual(
    compared.lines.map((line) => [
      line.import_revision,
      line.components.find((component) => component.component === 'FREIGHT')?.difference_vnd,
    ]),
    [
      [1, 10_000],
      [2, 5_000],
    ]
  );
  assert.equal(compared.suspected_overcharge_vnd, 5_000);
  assert.equal(compared.counts.OVERCHARGED, 1);

  // The effective import for B1 removed this parcel; do not revive revision 2.
  await statement('STAGED', 3, 30_000n, { tracking: 'OTHER-WAYBILL', returnFee: 0n });
  const removed = await report();
  assert.deepEqual(
    removed.lines.map((line) => line.import_revision),
    [1, 2]
  );
  assert.equal(removed.suspected_overcharge_vnd, 0);

  // A distinct batch is independent, even at a later account-wide revision.
  await statement('STAGED', 5, 32_000n, { batch: 'B2', returnFee: 0n });
  const independent = await report();
  assert.deepEqual(
    independent.lines.map((line) => line.import_revision),
    [1, 2, 5]
  );
  assert.equal(independent.suspected_overcharge_vnd, 2_000);
});
