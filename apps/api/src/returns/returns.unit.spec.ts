import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { expectedReturnsQuery } from './returns-input';
import { grantedRefs, shipmentScopeWhere } from './returns-scope';
import { expectedItem, expectedWhere, type ExpectedRow } from './returns-view';
import { ReturnsService } from './returns.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const OTHER = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SHIPMENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const RECORD = '01010101-0101-4101-8101-010101010101';

type Row = { id: string; code: string };
type IdWhere = { where: { merchant_id: string; id: { in: string[] } } };

/** Warehouse and branch tables that answer `id IN (...)` for one shop, as Prisma would. */
function rowReader(rows: Row[]) {
  const findMany = async ({ where }: IdWhere) =>
    where.merchant_id === SHOP ? rows.filter((row) => where.id.in.includes(row.id)) : [];
  return { warehouse: { findMany }, branch: { findMany } } as never;
}

function invalidField(run: () => unknown) {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    const body = err.getResponse() as { error: { code: string; fields: { field: string }[] } };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    return body.error.fields[0].field;
  }
  assert.fail('expected a 400');
}

test('AC-RET-01-04 the query takes page and page_size only, each once, strictly bounded', () => {
  assert.deepEqual(expectedReturnsQuery({}), { page: 1, page_size: 50 });
  assert.deepEqual(expectedReturnsQuery({ page: '3', page_size: '200' }), {
    page: 3,
    page_size: 200,
  });
  for (const page of ['0', '01', '1.5', '-1', '100001', ' 1', ['1', '2']])
    assert.equal(
      invalidField(() => expectedReturnsQuery({ page })),
      'page',
      String(page)
    );
  assert.equal(
    invalidField(() => expectedReturnsQuery({ page_size: '201' })),
    'page_size'
  );
  assert.equal(
    invalidField(() => expectedReturnsQuery({ status: 'RETURNING' })),
    'status'
  );
  // Text that is not shaped like a field name (it could carry data) is reported as `query`.
  assert.equal(
    invalidField(() => expectedReturnsQuery({ '0912345678': '' })),
    'query'
  );
  // D6's pattern is lowercase only: an uppercase key is outside it and stays `query`.
  for (const key of ['STATUS', 'Status', 'sTATUS'])
    assert.equal(
      invalidField(() => expectedReturnsQuery({ [key]: '1' })),
      'query',
      key
    );
});

test('AC-RET-01-03 granted references follow the order rule: ids, and codes no other row shadows', async () => {
  const rows = [
    { id: WH_A, code: 'HN-01' },
    // This row's code is the id of WH_B: a shipment storing it resolves to WH_B, not here.
    { id: OTHER, code: WH_B },
    { id: WH_B, code: 'HCM-01' },
  ];
  const db = rowReader(rows);
  const grant = (ids: string[]) => ({ all: false, ids });
  assert.deepEqual(await grantedRefs(db, 'warehouse', SHOP, grant([WH_A, OTHER])), [
    WH_A,
    OTHER,
    'HN-01',
  ]);
  assert.deepEqual(await grantedRefs(db, 'warehouse', SHOP, grant([])), []);
  assert.equal(await grantedRefs(db, 'warehouse', SHOP, { all: true, ids: [] }), null);
});

test('AC-RET-01-03 a scoped reader needs every present dimension granted; empty scope denies', async () => {
  const db = rowReader([{ id: WH_A, code: 'HN-01' }]);
  const none = { all: false, ids: [] };
  assert.deepEqual(
    await shipmentScopeWhere(db, SHOP, { tenantWide: true, branches: none, warehouses: none }),
    {}
  );
  const where = await shipmentScopeWhere(db, SHOP, {
    tenantWide: false,
    branches: { all: true, ids: [] },
    warehouses: { all: false, ids: [WH_A] },
  });
  assert.deepEqual(where, {
    AND: [
      { OR: [{ warehouse_id: { not: null } }, { branch_id: { not: null } }] },
      { OR: [{ warehouse_id: null }, { warehouse_id: { in: [WH_A, 'HN-01'] } }] },
      {},
    ],
  });
  const empty = await shipmentScopeWhere(db, SHOP, {
    tenantWide: false,
    branches: none,
    warehouses: none,
  });
  assert.deepEqual((empty.AND as unknown[])[1], {
    OR: [{ warehouse_id: null }, { warehouse_id: { in: [] } }],
  });
  assert.deepEqual((empty.AND as unknown[])[2], {
    OR: [{ branch_id: null }, { branch_id: { in: [] } }],
  });
});

test('AC-RET-01-01 the queue is this shop, RETURNING or RETURNED, and not received here', () => {
  assert.deepEqual(expectedWhere(SHOP, { id: 'scope' }), {
    AND: [
      { merchant_id: SHOP },
      { current_status: { in: ['RETURNING', 'RETURNED'] } },
      { NOT: { return_record: { is: { merchant_id: SHOP, received_at: { not: null } } } } },
      { id: 'scope' },
    ],
  });
});

function row(since: Date | null): ExpectedRow {
  return {
    id: SHIPMENT,
    order_id: USER,
    order_code: 'ORD-1',
    carrier_code: 'GHN',
    tracking_code: 'GHN123',
    current_status: 'RETURNING',
    warehouse_id: WH_A,
    branch_id: null,
    events: since ? [{ occurred_at: since }] : [],
  };
}

test('AC-RET-01-02 a row carries the return start and the shop record', () => {
  const at = new Date('2026-12-01T08:00:00Z');
  const due = new Date('2026-12-05T00:00:00Z');
  const own = expectedItem(row(at), { id: RECORD, expected_return_at: due });
  assert.equal(own.returning_since, '2026-12-01T08:00:00.000Z');
  assert.equal(own.return_record_id, RECORD);
  assert.equal(own.expected_return_at, '2026-12-05T00:00:00.000Z');
  const foreign = expectedItem(row(null), null);
  assert.equal(foreign.return_record_id, null);
  assert.equal(foreign.expected_return_at, null);
  assert.equal(foreign.returning_since, null);
  assert.deepEqual(Object.keys(own), [
    'shipment_id',
    'order_id',
    'order_code',
    'carrier_code',
    'tracking_code',
    'current_status',
    'warehouse_id',
    'branch_id',
    'returning_since',
    'return_record_id',
    'expected_return_at',
  ]);
});

/** A one-shop database: a WAREHOUSE user granted WH_A; records every shipment query. */
function fixture(permissions = ['shipment:receive_return']) {
  const queries: { findMany?: unknown; count?: unknown; records?: unknown; grants: number } = {
    grants: 0,
  };
  const userRow = {
    role: 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) =>
    where.merchant_id === SHOP ? userRow : null;
  const rows = [{ id: WH_A, code: 'HN-01' }];
  const findMany = async ({ where }: { where: { id?: { in: string[] }; OR?: unknown[] } }) => {
    queries.grants++;
    return where.id ? rows.filter((r) => where.id?.in.includes(r.id)) : rows;
  };
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findFirst: userLookup },
    warehouse: { findMany },
    branch: { findMany },
    shipment: {
      findMany: async (args: unknown) => {
        queries.findMany = args;
        return [row(null)];
      },
      count: async (args: unknown) => {
        queries.count = args;
        return 7;
      },
    },
    returnRecord: {
      findMany: async (args: { where: { merchant_id: string } }) => {
        queries.records = args;
        return args.where.merchant_id === SHOP
          ? [{ id: RECORD, shipment_id: SHIPMENT, expected_return_at: null }]
          : [{ id: OTHER, shipment_id: SHIPMENT, expected_return_at: null }];
      },
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new ReturnsService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'WAREHOUSE', sessionId: 's1' };
  return { service, actor, queries };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

test('AC-RET-01-03 a warehouse-scoped reader queries only its granted warehouse', async () => {
  const f = fixture();
  const page = await f.service.list(f.actor, { page: '2', page_size: '10' });
  assert.equal(page.total, 7);
  assert.deepEqual([page.page, page.page_size, page.items.length], [2, 10, 1]);
  const args = f.queries.findMany as { where: { AND: unknown[] }; skip: number; take: number };
  assert.deepEqual([args.skip, args.take], [10, 10]);
  assert.deepEqual(args.where.AND[0], { merchant_id: SHOP });
  const scope = JSON.stringify(args.where.AND[3]);
  assert.match(scope, /"warehouse_id":\{"in":\["0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d","HN-01"\]\}/);
  assert.deepEqual(f.queries.count, { where: args.where });
});

test('AC-RET-01-02 the return record read itself is pinned to the session shop', async () => {
  const f = fixture();
  const page = await f.service.list(f.actor, {});
  assert.equal(page.items[0].return_record_id, RECORD);
  assert.deepEqual(f.queries.records, {
    where: { merchant_id: SHOP, shipment_id: { in: [SHIPMENT] }, shipment: { merchant_id: SHOP } },
    select: { id: true, shipment_id: true, expected_return_at: true },
  });
});

test('AC-RET-01-05 permission is decided before the query: 403 wins over a bad key', async () => {
  const f = fixture(['shipment:track_exceptions']);
  assert.equal(await status(f.service.list(f.actor, { bogus: '1' })), 403);
  assert.equal(f.queries.findMany, undefined);
  const g = fixture();
  assert.equal(await status(g.service.list(g.actor, { bogus: '1' })), 400);
  assert.equal(g.queries.findMany, undefined);
  // D4: the branch/warehouse grants were read before the query was validated.
  assert.ok(g.queries.grants > 0);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('AC-RET-01-05 a GET body is refused; a zero length in any decimal spelling is no body', () => {
  // Path-scoped readers (`use(path, fn)`) never see this route; every app-wide middleware runs.
  const chain: Middleware[] = [];
  const use = (...args: unknown[]) => void (args.length === 1 && chain.push(args[0] as Middleware));
  applyBodyParsers({ use, set: () => undefined, useBodyParser: () => undefined } as never, 1024);
  const passes = (headers: Record<string, string>, path = '/api/v1/Returns/expected/') => {
    let passed = 0;
    let status = 0;
    const req = { method: 'GET', path, url: path, headers, resume: () => undefined };
    const res = { writeHead: (s: number) => (status = s), end: () => undefined };
    for (const fn of chain) fn(req, res, () => passed++);
    return status === 0 && passed === chain.length;
  };
  assert.equal(passes({}), true);
  for (const length of ['0', '00', '000']) assert.equal(passes({ 'content-length': length }), true);
  for (const length of ['1', '01', '-0', '+0', '0x0', 'abc'])
    assert.equal(passes({ 'content-length': length }), false, length);
  assert.equal(passes({ 'transfer-encoding': 'chunked' }), false);
  assert.equal(passes({ 'content-length': '5' }, '/api/v1/returns'), true);
});
