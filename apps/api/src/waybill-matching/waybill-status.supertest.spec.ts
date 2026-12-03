import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { WaybillProcessingStatusResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
/** Per-run unique codes: shipments.tracking_code is unique per shop, never across shops. */
const run = randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase();
const code = (name: string) => `${name}${run}`;
const sha = (text: string) => createHash('sha256').update(`${run}${text}`).digest('hex');
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let warehouseUser: string;
let otherOwner: string;
const accounts: Record<string, string> = {};
const merchantOf: Record<string, string> = {};
const shipments: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Status fixture',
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
  return { token, sid };
}

async function warehouse(merchant: string, name: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code: `${name}-${run}`,
      name,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  return row.id;
}

async function account(merchant: string, key: string, warehouse_id: string) {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: `${key}-${run}`,
      encrypted_credentials: 'x',
      warehouse_id,
    },
  });
  accounts[key] = row.id;
  merchantOf[key] = merchant;
}

async function shipment(key: string, acc: string, tracking: string, wh: string) {
  const merchant_id = merchantOf[acc];
  const order = await db.order.create({
    data: {
      merchant_id,
      order_code: `${key}-${run}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accounts[acc],
      tracking_code: tracking,
      warehouse_id: wh,
      current_status: 'DELIVERED',
    },
  });
  shipments[key] = row.id;
}

const zero = { cod_vnd: 0n, fee_surcharge_vnd: 0n, fee_cod_vnd: 0n, fee_insurance_vnd: 0n };
const complete = { ...zero, fee_base_vnd: 1000n, fee_return_vnd: 0n, fee_vat_vnd: 0n };
const blocking = [{ field: 'cod_vnd', code: 'REQUIRED', severity: 'BLOCKING' }];

/** A FEAT-IMP-04 import: STAGED lines are complete; a BLOCKED import's lines are ERROR lines. */
async function statement(acc: string, revision: number, blocked: boolean, waybills: string[]) {
  const merchant_id = merchantOf[acc];
  const row = await db.carrierStatementImport.create({
    data: {
      merchant_id,
      carrier_account_id: accounts[acc],
      revision,
      status: blocked ? 'BLOCKED' : 'STAGED',
      file_name: 'statement.csv',
      file_size_bytes: 10,
      file_sha256: sha(`${acc}${revision}`),
      storage_path: `fixture/${run}/${acc}/${revision}`,
      mapping_version: 1,
      normalization_version: 1,
      line_count: waybills.length,
      error_line_count: blocked ? waybills.length : 0,
      warning_line_count: 0,
      batches: [],
      created_by: randomUUID(),
    },
  });
  await db.carrierStatementImportLine.createMany({
    data: waybills.map((waybill, i) => ({
      import_id: row.id,
      merchant_id,
      row_number: i + 1,
      status: blocked ? 'ERROR' : 'VALID',
      raw_payload: { waybill },
      raw_sha256: sha(`${acc}${revision}${i}`),
      waybill,
      ...(blocked
        ? { issues: blocking }
        : {
            batch_ref: 'B1',
            reported_on: new Date('2026-12-01'),
            ...complete,
            fee_total_vnd: 1000n,
          }),
    })),
  });
}

const read = (token: string | null, query: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/waybill-processing-statuses?${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const q = (acc: string, waybill: string) =>
  `carrier_account_id=${accounts[acc]}&waybill=${encodeURIComponent(waybill)}`;
const data = (res: request.Response) => (res.body as WaybillProcessingStatusResponse).data;

function denied(res: request.Response, status: number, errorCode: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, errorCode);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL, else the CI runner's own database only when GITHUB_ACTIONS is 'true'; else fail.
  const ci = process.env.GITHUB_ACTIONS === 'true' ? 'postgresql://postgres:postgres' : '';
  const url =
    previousUrl?.trim().replace(/^["']|["']$/g, '') ||
    (ci && `${ci}@localhost:5433/shipde_dev?schema=public`);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  const postgres = parsed && /^postgres(?:ql)?:$/.test(parsed.protocol) && parsed.hostname;
  if (!postgres || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Processing status Supertests need a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Status shop' })),
  });
  const granted = await warehouse(shop, 'WH-A');
  const hidden = await warehouse(shop, 'WH-B');
  const foreignWh = await warehouse(other, 'WH-F');
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds reconciliation:run_review_audit; this one is granted the first warehouse only.
  accountant = (await session(shop, 'ACCOUNTANT', [granted])).token;
  warehouseUser = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await account(shop, 'main', granted);
  await account(shop, 'second', granted);
  await account(other, 'foreign', foreignWh);
  await shipment('matched', 'main', code('MAT'), granted);
  await shipment('source', 'main', code('SRC'), granted);
  await shipment('ambA', 'main', code('AMB'), granted);
  await shipment('ambB', 'main', code('amb'), granted);
  await shipment('hidden', 'main', code('HID'), hidden);
  await statement('main', 1, false, [code('MAT'), code('CAR'), code('AMB'), code('HID')]);
  await statement('main', 2, true, [code('MAT'), code('INC')]);
  // The same codes on another account of the shop and in another shop never count for 'main'.
  await statement('second', 1, false, [code('SRC'), code('CAR'), code('OTHER')]);
  await statement('foreign', 1, false, [code('SRC'), code('CAR')]);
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

test('AC-MAT-04-01 each waybill gets exactly one of the five statuses', async () => {
  const res = await read(owner, q('main', ` ${code('mat').toLowerCase()} `));
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as WaybillProcessingStatusResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(body.data.status, 'MATCHED');
  assert.equal(body.data.normalized_waybill, code('MAT'));
  assert.equal(body.data.shipment?.id, shipments.matched);
  assert.deepEqual(body.data.statement_lines, { staged: 1, blocked: 1 });
  const expected: [string, string, string | null][] = [
    ['SRC', 'SOURCE_ONLY', shipments.source],
    ['CAR', 'CARRIER_ONLY', null],
    ['AMB', 'AMBIGUOUS', null],
    ['INC', 'DATA_INCOMPLETE', null],
  ];
  for (const [name, status, shipment] of expected) {
    const row = data(await read(owner, q('main', code(name))));
    assert.equal(row.status, status, name);
    assert.equal(row.shipment?.id ?? null, shipment, name);
  }
});

test('AC-MAT-04-03 lines of another account or shop never count; another shop is invisible', async () => {
  const source = data(await read(owner, q('main', code('SRC')))).statement_lines;
  assert.deepEqual(source, { staged: 0, blocked: 0 });
  assert.equal(data(await read(owner, q('main', code('CAR')))).statement_lines.staged, 1);
  denied(await read(owner, q('main', code('OTHER'))), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(data(await read(owner, q('second', code('OTHER')))).status, 'CARRIER_ONLY');
  denied(await read(owner, q('foreign', code('CAR'))), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(otherOwner, q('main', code('CAR'))), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(data(await read(otherOwner, q('foreign', code('CAR')))).status, 'CARRIER_ONLY');
});

test('AC-MAT-04-04 an unknown waybill or a match outside the warehouse scope is a 404', async () => {
  denied(await read(owner, q('main', code('NONE'))), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(accountant, q('main', code('HID'))), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(data(await read(accountant, q('main', code('MAT')))).status, 'MATCHED');
  assert.equal(data(await read(owner, q('main', code('HID')))).status, 'MATCHED');
});

test('AC-MAT-04-05 bad parameters, a body, no session or no permission are refused', async () => {
  for (const query of [`${q('main', 'A1')}&phone=0901234567`, q('main', 'GHN 0901234567')]) {
    const res = await read(owner, query);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.doesNotMatch(res.text, /0901234567/, query);
  }
  const withBody = await read(owner, q('main', code('MAT')))
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  // D6: a body is judged only after the session and the permission (401/403 come first).
  const bodyOf = (token: string | null) =>
    read(token, q('main', code('MAT')))
      .set('Content-Type', 'application/json')
      .send('{"x":');
  denied(await bodyOf(null), 401, 'UNAUTHENTICATED');
  denied(await bodyOf(warehouseUser), 403, 'FORBIDDEN');
  denied(await read(null, q('main', code('MAT'))), 401, 'UNAUTHENTICATED');
  denied(await read(warehouseUser, 'phone=1'), 403, 'FORBIDDEN');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token, q('main', code('MAT')));
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
