import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  AuditDashboardFindingDetailResponse,
  AuditDashboardFindingsResponse,
  AuditDashboardResponse,
} from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { fixtures } from './audit-dashboard-fixture.test';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let branchScoped: string;
let warehouseScoped: string;
let opsManager: string;
let warehouseUser: string;
let otherOwner: string;
let ghnPrimaryFindingId: string;
let ghnSecondaryFindingId: string;
let branchOnlyShipmentId: string;
let branchOnlyFindingId: string;
let returnIssueId: string;
let unscopedCrossRowFindingId: string;
let foreignFindingId: string;

const getApi = (token: string | null, path: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/audit-dashboard${path}`)
    .set('x-correlation-id', randomUUID());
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
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  ) {
    throw new Error(
      '[FAIL_CLOSED] Audit dashboard A2 Supertests require a PostgreSQL DATABASE_URL.'
    );
  }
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
  const f = fixtures(app, db);

  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Audit dashboard A2 shop' })),
  });
  const ghnAccount = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      label: `GHN-${randomUUID()}`,
      encrypted_credentials: 'unused',
    },
  });
  const ghtkAccount = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHTK',
      label: `GHTK-${randomUUID()}`,
      encrypted_credentials: 'unused',
    },
  });
  const foreignAccount = await db.carrierAccount.create({
    data: {
      merchant_id: other,
      carrier_code: 'GHN',
      label: `OTHER-${randomUUID()}`,
      encrypted_credentials: 'unused',
    },
  });
  const branch = await db.branch.create({
    data: {
      merchant_id: shop,
      code: `BR-${randomUUID().slice(0, 8)}`,
      name: 'Chi nhánh A2',
    },
  });
  const wh = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${randomUUID().slice(0, 8)}`,
      name: 'Kho A2',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });

  const makeShipment = async (opts: {
    merchant_id: string;
    carrier_account_id: string;
    carrier_code: 'GHN' | 'GHTK';
    status: 'DELIVERED' | 'IN_TRANSIT';
    branch_id: string | null;
    warehouse_id: string | null;
    created_at: Date;
    quoted_fee?: bigint;
    charged_fee?: bigint | null;
  }) => {
    const code = `A2-${randomUUID().slice(0, 8)}`;
    const order = await db.order.create({
      data: {
        merchant_id: opts.merchant_id,
        order_code: code,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Test',
        recipient_address: 'Test',
        created_at: opts.created_at,
      },
    });
    return db.shipment.create({
      data: {
        merchant_id: opts.merchant_id,
        order_id: order.id,
        order_code: code,
        carrier_code: opts.carrier_code,
        carrier_account_id: opts.carrier_account_id,
        tracking_code: code.toUpperCase(),
        current_status: opts.status,
        branch_id: opts.branch_id,
        warehouse_id: opts.warehouse_id,
        declared_weight_g: 1000,
        charged_weight_g: 1300,
        quoted_fee: opts.quoted_fee ?? 30_000n,
        charged_fee: opts.charged_fee ?? 40_000n,
        cod_amount: 200_000n,
        cod_collected: 200_000n,
        created_at: opts.created_at,
      },
    });
  };

  const novMid = new Date('2026-11-15T05:00:00.000Z');
  const octMid = new Date('2026-10-10T05:00:00.000Z');
  const ghnInWh = await makeShipment({
    merchant_id: shop,
    carrier_account_id: ghnAccount.id,
    carrier_code: 'GHN',
    status: 'DELIVERED',
    branch_id: branch.code,
    warehouse_id: wh.code,
    created_at: novMid,
  });
  const ghtkBranchOnly = await makeShipment({
    merchant_id: shop,
    carrier_account_id: ghtkAccount.id,
    carrier_code: 'GHTK',
    status: 'IN_TRANSIT',
    branch_id: branch.code,
    warehouse_id: null,
    created_at: octMid,
  });
  branchOnlyShipmentId = ghtkBranchOnly.id;
  const ghnUnscoped = await makeShipment({
    merchant_id: shop,
    carrier_account_id: ghnAccount.id,
    carrier_code: 'GHN',
    status: 'DELIVERED',
    branch_id: null,
    warehouse_id: null,
    created_at: new Date('2026-11-20T05:00:00.000Z'),
  });
  const foreignShipment = await makeShipment({
    merchant_id: other,
    carrier_account_id: foreignAccount.id,
    carrier_code: 'GHN',
    status: 'DELIVERED',
    branch_id: null,
    warehouse_id: null,
    created_at: novMid,
  });

  const shopStmt = await db.carrierStatement.create({
    data: {
      merchant_id: shop,
      carrier_account_id: ghnAccount.id,
      period_start: new Date('2026-11-01T00:00:00.000Z'),
      period_end: new Date('2026-11-30T00:00:00.000Z'),
      checksum: '1'.repeat(64),
      file_storage_key: `fixture/${randomUUID()}`,
      status: 'RECONCILED',
      rows: {
        create: [
          {
            line_number: 7,
            tracking_code: ghnInWh.tracking_code,
            fee_type: 'FREIGHT',
            charged_weight_g: 1500,
            charged_fee: 45_000n,
            cod_collected: 200_000n,
            raw_data: { secret: 'never-expose' },
            match_status: 'MATCHED_EXACT',
            matched_shipment_id: ghnInWh.id,
          },
        ],
      },
    },
    include: { rows: true },
  });
  const foreignStmt = await db.carrierStatement.create({
    data: {
      merchant_id: other,
      carrier_account_id: foreignAccount.id,
      period_start: new Date('2026-11-01T00:00:00.000Z'),
      period_end: new Date('2026-11-30T00:00:00.000Z'),
      checksum: '2'.repeat(64),
      file_storage_key: `fixture/${randomUUID()}`,
      status: 'RECONCILED',
      rows: {
        create: [
          {
            line_number: 1,
            tracking_code: ghnUnscoped.tracking_code,
            fee_type: 'SURCHARGE',
            charged_weight_g: 9999,
            charged_fee: 999_000n,
            cod_collected: 0n,
            raw_data: {},
            match_status: 'MATCHED_EXACT',
            matched_shipment_id: ghnUnscoped.id,
          },
        ],
      },
    },
    include: { rows: true },
  });

  const ownerSession = await f.session(shop, 'OWNER');
  owner = ownerSession.token;

  const primary = await db.discrepancy.create({
    data: {
      merchant_id: shop,
      shipment_id: ghnInWh.id,
      tracking_code: ghnInWh.tracking_code,
      statement_row_id: shopStmt.rows[0].id,
      type: 'D2_FREIGHT',
      status: 'CONFIRMED',
      amount: 15_000n,
      created_at: new Date('2026-11-16T05:00:00.000Z'),
    },
  });
  ghnPrimaryFindingId = primary.id;
  const secondary = await db.discrepancy.create({
    data: {
      merchant_id: shop,
      shipment_id: ghnInWh.id,
      tracking_code: ghnInWh.tracking_code,
      statement_row_id: shopStmt.rows[0].id,
      type: 'D1_WEIGHT',
      status: 'OPEN',
      amount: 25_000n,
      created_at: new Date('2026-11-16T06:00:00.000Z'),
    },
  });
  ghnSecondaryFindingId = secondary.id;
  const retIssue = await db.discrepancy.create({
    data: {
      merchant_id: shop,
      shipment_id: ghnInWh.id,
      tracking_code: ghnInWh.tracking_code,
      type: 'R1_RETURN_GOODS',
      status: 'OPEN',
      amount: 500_000n,
      created_at: new Date('2026-11-16T07:00:00.000Z'),
    },
  });
  returnIssueId = retIssue.id;
  const branchOnly = await db.discrepancy.create({
    data: {
      merchant_id: shop,
      shipment_id: ghtkBranchOnly.id,
      tracking_code: ghtkBranchOnly.tracking_code,
      type: 'D5_COD_MISMATCH',
      status: 'OPEN',
      amount: 80_000n,
      created_at: new Date('2026-10-12T05:00:00.000Z'),
    },
  });
  branchOnlyFindingId = branchOnly.id;
  const crossRow = await db.discrepancy.create({
    data: {
      merchant_id: shop,
      shipment_id: ghnUnscoped.id,
      tracking_code: ghnUnscoped.tracking_code,
      statement_row_id: foreignStmt.rows[0].id,
      type: 'D3_SURCHARGE',
      status: 'RESOLVED',
      amount: 10_000n,
      created_at: new Date('2026-11-21T05:00:00.000Z'),
    },
  });
  unscopedCrossRowFindingId = crossRow.id;
  const foreignDisc = await db.discrepancy.create({
    data: {
      merchant_id: other,
      shipment_id: foreignShipment.id,
      tracking_code: foreignShipment.tracking_code,
      type: 'D1_WEIGHT',
      status: 'OPEN',
      amount: 7_000_000n,
      created_at: new Date('2026-11-16T05:00:00.000Z'),
    },
  });
  foreignFindingId = foreignDisc.id;

  await db.findingCase.create({
    data: {
      merchant_id: shop,
      discrepancy_id: primary.id,
      status: 'INTERNALLY_VERIFIED',
      suspected_vnd: 15_000n,
      verified_vnd: 15_000n,
      accepted_vnd: null,
      received_vnd: null,
      opened_by: ownerSession.userId,
    },
  });
  await db.claim.create({
    data: {
      merchant_id: shop,
      shipment_id: ghnInWh.id,
      discrepancy_id: primary.id,
      claim_type: 'FEE',
      status: 'ACCEPTED',
      requested_amount: 15_000n,
      accepted_amount: 12_000n,
      recovered_amount: 0n,
      deadline_at: new Date('2026-12-30T00:00:00.000Z'),
      created_at: new Date('2026-11-18T05:00:00.000Z'),
    },
  });

  // Branch-scoped Accountant (sees ghnInWh + ghtkBranchOnly, NOT ghnUnscoped).
  const brSession = await f.session(shop, 'ACCOUNTANT', ['*']);
  await db.user.update({ where: { id: brSession.userId }, data: { store_scopes: [branch.id] } });
  branchScoped = brSession.token;
  // Warehouse-scoped Accountant with wildcard branch access.
  warehouseScoped = (await f.session(shop, 'ACCOUNTANT', [wh.id])).token;
  // Ops manager V custom role with reconciliation:view_audit, scoped to wh.
  const ops = await db.role.create({
    data: {
      merchant_id: shop,
      name: `Ops A2 ${randomUUID().slice(0, 6)}`,
      permissions: { create: [{ permission: { connect: { code: 'reconciliation:view_audit' } } }] },
    },
  });
  opsManager = (await f.session(shop, 'OPS_CSKH', [wh.id], ops.id)).token;
  warehouseUser = (await f.session(shop, 'WAREHOUSE')).token;
  otherOwner = (await f.session(other, 'OWNER')).token;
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

test('AC-DASH-03-08 explicit period and carrier filters narrow summary while preserving A1 shape', async () => {
  const novGhn = await getApi(owner, '?from=2026-11-01&to=2026-11-30&carrier_code=GHN');
  assert.equal(novGhn.status, 200);
  assert.equal(novGhn.headers['cache-control'], 'private, no-store');
  const d = (novGhn.body as AuditDashboardResponse).data;
  assert.deepEqual(Object.keys(d).sort(), [
    'data_quality',
    'findings',
    'money_levels',
    'shipment_statuses',
  ]);
  // R1_RETURN_GOODS (500_000) must not pollute suspected money; only D1_WEIGHT (25_000) counts.
  assert.deepEqual(d.money_levels, {
    suspected: { count: 1, amount_vnd: 25_000 },
    verified: { count: 1, amount_vnd: 15_000 },
    carrier_accepted: { count: 1, amount_vnd: 12_000 },
    bank_received: { count: 0, amount_vnd: 0 },
  });
  assert.equal(d.data_quality?.statement_rows.matched_exact, 1);

  // Carrier GHTK in November has zero shipments/findings; in October it has 1 D5_COD_MISMATCH.
  const novGhtk = await getApi(owner, '?from=2026-11-01&to=2026-11-30&carrier_code=GHTK');
  assert.equal(novGhtk.status, 200);
  assert.equal((novGhtk.body as AuditDashboardResponse).data.money_levels.suspected.count, 0);
  const octGhtk = await getApi(owner, '?from=2026-10-01&to=2026-10-31&carrier_code=GHTK');
  assert.equal(octGhtk.status, 200);
  assert.deepEqual((octGhtk.body as AuditDashboardResponse).data.money_levels.suspected, {
    count: 1,
    amount_vnd: 80_000,
  });

  // Invalid filter fails 400 without echo.
  const bad = await getApi(owner, '?carrier_code=SECRET_CARRIER');
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.doesNotMatch(JSON.stringify(bad.body), /SECRET_CARRIER/);
});

test('AC-DASH-03-09/10 findings list and detail expose lineage, case money levels and sibling findings', async () => {
  const listRes = await getApi(
    owner,
    '/findings?from=2026-11-01&to=2026-11-30&carrier_code=GHN&page=1&page_size=2'
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers['cache-control'], 'private, no-store');
  const list = (listRes.body as AuditDashboardFindingsResponse).data;
  // 3 November GHN audit findings (D1, D2, D3); R1_RETURN_GOODS excluded.
  assert.equal(list.total, 3);
  assert.equal(list.items.length, 2);
  assert.equal(list.has_more, true);

  const detailRes = await getApi(owner, `/findings/${ghnPrimaryFindingId}`);
  assert.equal(detailRes.status, 200);
  const detail = (detailRes.body as AuditDashboardFindingDetailResponse).data;
  assert.equal(detail.finding.finding_id, ghnPrimaryFindingId);
  assert.equal(detail.finding.evidence.observed, 45_000);
  assert.equal(detail.lineage.statement_row?.statement_checksum, '1'.repeat(64));
  assert.equal(detail.lineage.statement_row?.match_status, 'MATCHED_EXACT');
  assert.equal(detail.case?.status, 'INTERNALLY_VERIFIED');
  assert.deepEqual(detail.case?.money_levels, {
    suspected_vnd: 15_000,
    verified_vnd: 15_000,
    accepted_vnd: null,
    received_vnd: null,
  });
  assert.equal(detail.claims.length, 1);
  assert.equal(detail.claims[0].accepted_amount_vnd, 12_000);
  assert.equal(detail.sibling_finding_count, 1);
  assert.equal(detail.sibling_findings[0].finding_id, ghnSecondaryFindingId);
  assert.doesNotMatch(JSON.stringify(detailRes.body), /never-expose/);

  // Non-audit return issue id, undecodable id and query params behave canonically.
  denied(await getApi(owner, `/findings/${returnIssueId}`), 404, 'RESOURCE_NOT_FOUND');
  denied(await getApi(owner, '/findings/%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await getApi(owner, `/findings/${ghnPrimaryFindingId}?leak=1`), 400, 'VALIDATION_ERROR');
  const withBody = await getApi(owner, '/findings')
    .set('Content-Type', 'application/json')
    .send('{"broken":');
  assert.equal(withBody.status, 200);
});

test('AC-DASH-03-11/12 cross-tenant isolation, branch/warehouse scopes and access control', async () => {
  // Finding citing another shop's statement row strips foreign lineage and observed amount.
  const crossRes = await getApi(owner, `/findings/${unscopedCrossRowFindingId}`);
  assert.equal(crossRes.status, 200);
  const cross = (crossRes.body as AuditDashboardFindingDetailResponse).data;
  assert.equal(cross.lineage.statement_row, null);
  assert.equal(cross.finding.evidence.statement_row, null);
  assert.equal(cross.finding.evidence.observed, 40_000);
  assert.equal(cross.finding.evidence.observed_source, 'SHIPMENT');

  // Foreign tenant cannot read shop's finding; shop cannot read foreign finding.
  denied(await getApi(otherOwner, `/findings/${ghnPrimaryFindingId}`), 404, 'RESOURCE_NOT_FOUND');
  denied(await getApi(owner, `/findings/${foreignFindingId}`), 404, 'RESOURCE_NOT_FOUND');

  // Branch-scoped accountant sees ghnInWh (2 findings) + ghtkBranchOnly (1 finding), not ghnUnscoped.
  const brList = await getApi(branchScoped, '/findings');
  assert.equal(brList.status, 200);
  assert.equal((brList.body as AuditDashboardFindingsResponse).data.total, 3);
  denied(
    await getApi(branchScoped, `/findings/${unscopedCrossRowFindingId}`),
    404,
    'RESOURCE_NOT_FOUND'
  );

  // Both warehouse-scoped actors have wildcard branch access. A branch-only shipment has no warehouse to check.
  const opsList = await getApi(opsManager, '/findings');
  assert.equal(opsList.status, 200);
  const allowed = (opsList.body as AuditDashboardFindingsResponse).data;
  assert.equal(allowed.total, 3);
  assert.deepEqual(
    new Set(allowed.items.map((item) => item.finding.finding_id)),
    new Set([ghnPrimaryFindingId, ghnSecondaryFindingId, branchOnlyFindingId])
  );
  assert.equal((await getApi(opsManager, `/findings/${ghnPrimaryFindingId}`)).status, 200);
  denied(
    await getApi(opsManager, `/findings/${unscopedCrossRowFindingId}`),
    404,
    'RESOURCE_NOT_FOUND'
  );

  const whList = await getApi(warehouseScoped, '/findings');
  assert.equal(whList.status, 200);
  assert.deepEqual((whList.body as AuditDashboardFindingsResponse).data, allowed);

  const ungranted = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${randomUUID().slice(0, 8)}`,
      name: 'Kho ngoài phạm vi',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  await db.shipment.update({
    where: { id: branchOnlyShipmentId },
    data: { warehouse_id: ungranted.code },
  });
  for (const token of [opsManager, warehouseScoped]) {
    const list = await getApi(token, '/findings');
    assert.equal(list.status, 200);
    const scoped = (list.body as AuditDashboardFindingsResponse).data;
    assert.equal(scoped.total, 2);
    assert.deepEqual(
      new Set(scoped.items.map((item) => item.finding.finding_id)),
      new Set([ghnPrimaryFindingId, ghnSecondaryFindingId])
    );
    denied(await getApi(token, `/findings/${branchOnlyFindingId}`), 404, 'RESOURCE_NOT_FOUND');
  }

  // Unauthenticated, unauthorized role, and revoked session are denied.
  denied(await getApi(null, '/findings'), 401, 'UNAUTHENTICATED');
  denied(await getApi(warehouseUser, '/findings'), 403, 'FORBIDDEN');
  denied(await getApi(warehouseUser, `/findings/${ghnPrimaryFindingId}`), 403, 'FORBIDDEN');
});
