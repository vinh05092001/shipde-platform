import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './user-export.fixture';
import { CanonicalApiException } from '../auth/auth.service';
import { WarehousesService } from '../warehouses/warehouses.service';
import type { PrismaService } from '../prisma/prisma.service';

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const base = { merchant_id: 'shop-a', status: 'active', is_default: false, contact_name: 'Kho' };
const warehouses = [1, 2, 3].map((n) => ({
  ...base,
  id: ID(n),
  code: `WH-${n}`,
  name: `Kho số ${n}`,
  contact_phone: '0912345678',
  contact_email: 'kho@shopde.test',
  address_line: '1 Lê Lợi',
  ward: null,
  district: 'Q1',
  city: 'HCM',
  created_at: new Date(n * 1000),
}));
// A foreign warehouse whose id and code both appear in the actor's scope list.
const foreign = { ...warehouses[0], id: ID(9), merchant_id: 'shop-b', name: 'Kho ngoại' };

type Where = {
  merchant_id: string;
  status?: string;
  id?: { in: string[] };
  OR?: { id?: { in: string[] }; code?: { in: string[] } }[];
};
function warehouseFixture(scopes: string[], permissions = ['iam:shop_config']) {
  const f = fixture(permissions);
  const live = { scopes };
  const queries: Where[] = [];
  const match = (where: Where) => {
    queries.push(where);
    return [...warehouses, foreign].filter(
      (w) =>
        w.merchant_id === where.merchant_id &&
        (where.status === undefined || w.status === where.status) &&
        (!where.id || where.id.in.includes(w.id)) &&
        (!where.OR || where.OR.some((c) => c.id?.in.includes(w.id) || c.code?.in.includes(w.code)))
    );
  };
  Object.assign(f.db, {
    warehouse: {
      count: ({ where }: { where: Where }) => match(where).length,
      findMany: ({ where }: { where: Where }) => match(where),
    },
  });
  Object.assign(f.db.user, {
    findFirst: ({ where }: { where: { id: string; merchant_id: string } }) =>
      where.id === f.actor.userId && where.merchant_id === f.actor.merchantId
        ? // A scoped shop-config holder: the system Owner is shop-wide (FEAT-WH-01), so scope
          // filtering is exercised with a non-Owner role whose permissions come from the fixture.
          { role: 'OPS_CSKH', custom_role_id: 'r-shop-config', warehouse_scopes: live.scopes }
        : null,
  });
  const create = () =>
    f.service.createExportJob(
      f.actor.merchantId,
      f.actor,
      { resource: 'warehouses', format: 'csv' } as never,
      '127.0.0.1',
      'request'
    );
  return { ...f, live, queries, create };
}
const csvOf = async (f: ReturnType<typeof warehouseFixture>, id: string) =>
  (await f.download(id)).fileBuffer.toString('utf8');

test('AC-COM-05-05 scopes match by id or code inside the session tenant only', async () => {
  const f = warehouseFixture(['WH-1', ID(2), ID(9), 'not-a-uuid']);
  const { data } = await f.create();
  assert.deepEqual(data.row_results, [
    { row_index: 1, entity_id: ID(1), status: 'succeeded' },
    { row_index: 2, entity_id: ID(2), status: 'succeeded' },
    {
      row_index: 3,
      status: 'skipped',
      error_code: 'SCOPE_FORBIDDEN',
      error_message: 'Kho hàng nằm ngoài phạm vi kho được phân công',
    },
  ]);
  assert.equal(data.succeeded_rows, 2);
  assert.equal(data.failed_rows, 1);
  const csv = await csvOf(f, data.id);
  assert.ok(csv.includes(`${ID(1)},WH-1,Kho số 1,active,false,Kho,091****678,k*o@shopde.test`));
  assert.ok(csv.includes(ID(2)));
  for (const hidden of [ID(3), 'Kho số 3', ID(9), 'Kho ngoại', '0912345678']) {
    assert.ok(!csv.includes(hidden), hidden);
  }
  assert.ok(f.queries.every((q) => q.merchant_id === 'shop-a'));
  const scoped = f.queries.find((q) => q.OR)!;
  assert.deepEqual(
    scoped.OR![0].id!.in,
    [ID(2), ID(9)],
    'malformed ids never reach the uuid column'
  );
  // The query predicate and WarehousesService.hasWarehouseAccess agree on every tenant row.
  const access = new WarehousesService({} as PrismaService);
  for (const w of warehouses) {
    assert.equal(csv.includes(w.id), access.hasWarehouseAccess(f.live.scopes, w), w.code);
  }
});

test('AC-COM-05-05 an empty scope exports no warehouse and loads no row', async () => {
  const f = warehouseFixture([]);
  const { data } = await f.create();
  assert.equal(data.succeeded_rows, 0);
  assert.equal(data.failed_rows, 3);
  assert.ok(data.row_results!.every((r) => r.error_code === 'SCOPE_FORBIDDEN' && !r.entity_id));
  assert.ok(
    f.queries.every((q) => !q.OR && !q.id),
    'only tenant counts run'
  );
  const csv = await csvOf(f, data.id);
  assert.ok(!warehouses.some((w) => csv.includes(w.id) || csv.includes(w.code)));
});

test("AC-COM-05-05 '*' exports every warehouse of the session tenant and none of another", async () => {
  const f = warehouseFixture(['*']);
  const { data } = await f.create();
  assert.equal(data.succeeded_rows, 3);
  assert.ok(!(await csvOf(f, data.id)).includes(ID(9)));
});

test('Owner shop-wide: the system Owner with empty stored scopes exports every shop warehouse', async () => {
  const f = warehouseFixture([]);
  Object.assign(f.db.user, {
    findFirst: ({ where }: { where: { id: string; merchant_id: string } }) =>
      where.id === f.actor.userId && where.merchant_id === f.actor.merchantId
        ? { role: 'OWNER', custom_role_id: null, warehouse_scopes: [] }
        : null,
  });
  const { data } = await f.create();
  assert.equal(data.succeeded_rows, 3);
  assert.ok(!(await csvOf(f, data.id)).includes(ID(9)));
});

test('AC-COM-05-05 download fails closed once live scopes stop covering the file', async () => {
  const f = warehouseFixture(['WH-1', 'WH-2']);
  const { data } = await f.create();
  f.live.scopes = ['WH-1'];
  await assert.rejects(
    f.download(data.id),
    (err) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 403 &&
      err.code === 'SCOPE_FORBIDDEN'
  );
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['EXPORT_REQUESTED']
  );
});

test('AC-COM-05-06 warehouse export requires iam:shop_config, not user-export rights', async () => {
  const f = warehouseFixture(['*'], ['iam:manage_users', 'pii:unmask']);
  await assert.rejects(
    f.create(),
    (err) =>
      err instanceof CanonicalApiException && err.getStatus() === 403 && err.code === 'FORBIDDEN'
  );
  assert.equal(f.job(), undefined);
  assert.deepEqual(f.audits, []);
});
