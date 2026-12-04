import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma, type RoleEnum } from '@prisma/client';
import type { ShipmentExpectedFeeResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

/** FEAT-AUD-01 A2: the expected fee from an approved rate version, over HTTP and PostgreSQL. */
const shop = randomUUID();
const author = randomUUID();
const reviewer = randomUUID();
const PURGE = `SELECT set_config('shipde.quote_snapshot_purge', 'on', true)`;
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let account = '';
let versionId = '';
let cardId = '';
const shipments: Record<string, string> = {};

async function session(role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Approved fee fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: shop, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: shop, token });
  return token;
}

const hex = (c: string) => c.repeat(64);

/** A shipment from the Hà Nội warehouse, its order quoted for each of `services`. */
async function shipment(key: string, wh: string, province: string, services: string[]) {
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: province,
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  for (const service_code of services)
    await db.quoteSnapshot.create({
      data: {
        merchant_id: shop,
        order_id: order.id,
        carrier_account_id: account,
        carrier_code: 'GHN',
        service_code,
        capture_key: randomUUID(),
        content_sha256: hex('a'),
        request_body: '{}',
        request_sha256: hex('b'),
        response_body: '{}',
        response_sha256: hex('c'),
        normalized: {},
        total_payable_vnd: 0n,
        fee_catalog_revision: 'r1',
        adapter_version: 'v1',
        received_at: new Date(),
        expires_at: new Date(Date.now() + 3_600_000),
        expiry_source: 'PROVIDER',
        captured_by: author,
      },
    });
  const row = await db.shipment.create({
    data: {
      merchant_id: shop,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: `APF${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: wh,
      declared_weight_g: 1200,
    },
  });
  shipments[key] = row.id;
}

/** FEAT-RATE-02 GOLD-1 for INTRA_PROVINCE, stored as `status` with consistent review columns. */
async function version(service_code: string, status: 'APPROVED' | 'DRAFT') {
  const reviewed =
    status === 'APPROVED'
      ? {
          submitted_by: author,
          submitted_at: new Date(),
          reviewed_by: reviewer,
          reviewed_at: new Date(),
        }
      : {};
  const rule = (from: number, to: number, fee: bigint, step?: [number, bigint]) => ({
    merchant_id: shop,
    zone: 'INTRA_PROVINCE',
    weight_from_g: from,
    weight_to_g: to,
    fee_vnd: fee,
    step_g: step ? step[0] : null,
    step_fee_vnd: step ? step[1] : null,
  });
  const row = await db.rateContractVersion.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      service_code,
      version: 1,
      status,
      effective_from: new Date('2020-01-01T00:00:00Z'),
      source_reference: 'Contract annex 2',
      volumetric_divisor: 5000,
      weight_rounding_step_g: 500,
      vat_rate_bps: 800,
      prices_include_vat: false,
      vat_rounding: 'HALF_UP',
      created_by: author,
      ...reviewed,
    },
  });
  await db.rateRule.createMany({
    data: [
      rule(0, 500, 15_000n),
      rule(500, 1000, 18_000n),
      rule(1000, 2000, 22_000n, [500, 2_500n]),
    ].map((r) => ({ ...r, version_id: row.id })),
  });
  return row.id;
}

const read = (token: string, id: string) =>
  request(app.getHttpServer())
    .get(`/api/v1/shipments/${id}/expected-fee`)
    .set('Authorization', `Bearer ${token}`)
    .set('x-correlation-id', randomUUID());
const data = async (token: string, key: string) => {
  const res = await read(token, shipments[key]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return (res.body as ShipmentExpectedFeeResponse).data;
};

before(async () => {
  // Same database rule as expected-fee.supertest.spec.ts: DATABASE_URL, or CI's own database.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!url || !parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || parsed.pathname.length < 2)
    throw new Error(
      '[FAIL_CLOSED] Approved expected-fee Supertests require a PostgreSQL DATABASE_URL.'
    );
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
  await db.merchant.create({ data: { id: shop, code: shop, name: 'Approved fee shop' } });
  owner = await session('OWNER');
  // ACCOUNTANT holds both reconciliation permissions but no carrier account grant (default []).
  accountant = await session('ACCOUNTANT');
  const acc = await db.carrierAccount.create({
    data: { merchant_id: shop, carrier_code: 'GHN', label: 'gold', encrypted_credentials: 'x' },
  });
  account = acc.id;
  const wh = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${shop.slice(0, 8)}`,
      name: 'Hà Nội',
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Hà Nội',
      address_json: {},
    },
  });
  const card = await db.rateCard.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      effective_from: new Date('2020-01-01T00:00:00Z'),
      checksum: 'f'.repeat(64),
      tiers: {
        create: [
          { route_type: 'INTRA_PROVINCE', weight_from_g: 0, weight_to_g: 5000, base_fee: 9_000n },
        ],
      },
    },
  });
  cardId = card.id;
  versionId = await version('STANDARD', 'APPROVED');
  await version('EXPRESS', 'DRAFT');
  await shipment('applied', wh.id, 'Thành phố Hà Nội', ['STANDARD']);
  await shipment('inter', wh.id, 'Đà Nẵng', ['STANDARD']);
  await shipment('unquoted', wh.id, 'Hà Nội', []);
  await shipment('two', wh.id, 'Hà Nội', ['STANDARD', 'EXPRESS']);
  await shipment('draft', wh.id, 'Hà Nội', ['EXPRESS']);
});

after(async () => {
  try {
    if (db) {
      // Quote snapshots are immutable; deleting them needs the approved purge flag (FEAT-QTE-03 D6).
      await db.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.raw(PURGE));
        await tx.quoteSnapshot.deleteMany({ where: { merchant_id: shop } });
      });
      await db.merchant.deleteMany({ where: { id: shop } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-AUD-01-07 the approved version prices base freight and VAT, authoritative', async () => {
  const res = await read(owner, shipments.applied);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const view = (res.body as ShipmentExpectedFeeResponse).data;
  assert.deepEqual(
    [view.status, view.authoritative, view.rate_version_status, view.rate_card],
    ['CALCULATED', true, 'APPLIED', null]
  );
  assert.deepEqual(view.rate_version, {
    id: versionId,
    version: 1,
    service_code: 'STANDARD',
    effective_from: '2020-01-01',
    effective_to: null,
    zone: 'INTRA_PROVINCE',
  });
  assert.deepEqual(
    view.components.map((c) => [c.code, c.amount]),
    [
      ['BASE_FREIGHT', 22_000],
      ['VAT', 1_760],
    ]
  );
  assert.equal(view.expected_total, 23_760);
});

test('AC-AUD-01-09 an inter-province shipment has no zone yet: no amount, card not used', async () => {
  const view = await data(owner, 'inter');
  assert.deepEqual([view.status, view.reasons], ['DATA_INCOMPLETE', ['ZONE_UNRESOLVED']]);
  assert.deepEqual([view.expected_total, view.rate_card, view.authoritative], [null, null, false]);
});

test('AC-AUD-01-10 without a quoted service, a covering version or a grant, the card result shows', async () => {
  for (const [token, key, gap] of [
    [owner, 'unquoted', 'SERVICE_UNRESOLVED'],
    [owner, 'two', 'SERVICE_AMBIGUOUS'],
    [owner, 'draft', 'UNCOVERED'],
    [accountant, 'applied', 'NOT_GRANTED'],
  ] as const) {
    const view = await data(token, key);
    assert.equal(view.rate_version_status, gap, key);
    assert.deepEqual(
      [view.authoritative, view.rate_version, view.rate_card?.id, view.expected_total],
      [false, null, cardId, 9_000],
      key
    );
  }
});
