import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { BulkActionResponseData } from '@shipde/contracts';
import { startBulkSuite, type BulkSuite } from './bulk.supertest-support.spec';

let suite: BulkSuite;
let shopAdmin: string;
let userAdmin: string;
const tag = randomUUID().slice(0, 8);

async function adminWith(permission: string, scopes: { store: string[]; warehouse: string[] }) {
  const role = await suite.prisma.role.create({
    data: {
      merchant_id: suite.merchantId,
      name: `Bulk shop ${permission} ${tag}`,
      permissions: { create: [{ permission: { connect: { code: permission } } }] },
    },
  });
  const user = await suite.createUser({
    store_scopes: scopes.store,
    warehouse_scopes: scopes.warehouse,
  });
  await suite.prisma.user.update({
    where: { merchant_id: suite.merchantId, id: user.id },
    data: { custom_role_id: role.id },
  });
  return suite.createSession(user);
}

function branch(code: string, status = 'ACTIVE', is_default = false, merchant_id?: string) {
  return suite.prisma.branch.create({
    data: {
      merchant_id: merchant_id ?? suite.merchantId,
      code: `${code}-${tag}`,
      name: `Branch ${code}`,
      phone: '0901234567',
      status,
      is_default,
    },
  });
}

function warehouse(code: string, status = 'active', is_default = false) {
  return suite.prisma.warehouse.create({
    data: {
      merchant_id: suite.merchantId,
      code: `${code}-${tag}`,
      name: `Warehouse ${code}`,
      status,
      is_default,
      contact_name: 'Nguyễn Văn An',
      contact_phone: '0907654321',
      address_line: '1 Test street',
      district: 'Quận 1',
      city: 'Hồ Chí Minh',
      address_json: {},
    },
  });
}

before(async () => {
  suite = await startBulkSuite();
  shopAdmin = await adminWith('iam:shop_config', {
    store: [`north-${tag}`],
    warehouse: [`north-${tag}`],
  });
  userAdmin = await adminWith('iam:manage_users', { store: ['*'], warehouse: ['*'] });
});

after(async () => {
  if (!suite) return;
  const where = { merchant_id: { in: [suite.merchantId, suite.otherMerchantId] } };
  await suite.prisma.branch.deleteMany({ where });
  await suite.prisma.warehouse.deleteMany({ where });
  await suite.close();
});

async function run(body: object, token = suite.ownerToken): Promise<BulkActionResponseData> {
  const res = await suite.post(token).send(body).expect(200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  return res.body.data;
}

const audits = (action: string) =>
  suite.prisma.auditLog.findMany({ where: { merchant_id: suite.merchantId, action } });

test('BR-COM03-09 and AC-COM-03-03 keep the default branch and never touch a foreign one', async () => {
  const main = await branch('main', 'ACTIVE', true);
  const spare = await branch('spare');
  const foreign = await branch('foreign', 'ACTIVE', false, suite.otherMerchantId);
  const ids = [main.id, spare.id, foreign.id];
  const data = await run({ entity_type: 'branches', action: 'deactivate', confirm: true, ids });

  assert.deepEqual(
    data.results.map((r) => r.error?.code ?? r.status),
    ['CANNOT_DEACTIVATE_DEFAULT_BRANCH', 'SUCCEEDED', 'ITEM_NOT_FOUND']
  );
  assert.equal(data.is_partial_failure, true);
  const rows = await suite.prisma.branch.findMany({ where: { id: { in: ids } } });
  const status = new Map(rows.map((r) => [r.id, r.status]));
  assert.deepEqual([status.get(main.id), status.get(spare.id)], ['ACTIVE', 'INACTIVE']);
  assert.equal(status.get(foreign.id), 'ACTIVE');
  const rowsAudited = (await audits('BRANCH_DEACTIVATED')).filter((a) => ids.includes(a.entity_id));
  assert.deepEqual(
    rowsAudited.map((a) => [a.entity_id, a.user_id]),
    [[spare.id, suite.owner.id]]
  );
});

test('AC-COM-03-05 a scoped shop admin activates only warehouses its grants name', async () => {
  const north = await warehouse('north', 'inactive');
  const south = await warehouse('south', 'inactive');
  const data = await run(
    { entity_type: 'warehouses', action: 'activate', ids: [north.id, south.id] },
    shopAdmin
  );
  assert.deepEqual(
    data.results.map((r) => r.error?.code ?? r.status),
    ['SUCCEEDED', 'SCOPE_FORBIDDEN']
  );
  const rows = await suite.prisma.warehouse.findMany({
    where: { id: { in: [north.id, south.id] } },
  });
  assert.deepEqual(
    rows.map((r) => [r.id, r.status]).sort(),
    [
      [north.id, 'active'],
      [south.id, 'inactive'],
    ].sort()
  );
});

test('BR-COM03-09 never deactivates the default warehouse', async () => {
  const main = await warehouse('wh-main', 'active', true);
  const data = await run({
    entity_type: 'warehouses',
    action: 'deactivate',
    confirm: true,
    ids: [main.id],
  });
  assert.equal(data.results[0].error?.code, 'CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE');
  const row = await suite.prisma.warehouse.findUniqueOrThrow({ where: { id: main.id } });
  assert.equal(row.status, 'active');
});

test('AC-COM-03-04 iam:manage_users alone cannot run branch actions', async () => {
  const spare = await branch('denied');
  const res = await suite
    .post(userAdmin)
    .send({ entity_type: 'branches', action: 'deactivate', confirm: true, ids: [spare.id] })
    .expect(403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
  assert.ok(res.body.meta.correlation_id);
  const row = await suite.prisma.branch.findUniqueOrThrow({ where: { id: spare.id } });
  assert.equal(row.status, 'ACTIVE');
});

test('AC-COM-03-12 exports warehouses with masked contacts and one audit', async () => {
  const north = await warehouse('export', 'active');
  const res = await suite
    .post(suite.ownerToken)
    .send({ entity_type: 'warehouses', action: 'export_csv', ids: [north.id] })
    .expect(200);
  const data = res.body.data as BulkActionResponseData & { csv: string };
  const [header, line, end] = data.csv.split('\r\n');
  assert.equal(
    header,
    'id,name,code,contact_name_masked,contact_phone_masked,district,city,status,is_default,created_at'
  );
  assert.ok(line.startsWith(`${north.id},Warehouse export,export-${tag},N*** V*** A***,`));
  assert.equal(end, '');
  assert.doesNotMatch(data.csv, /0907654321|Nguyễn|Test street/);
  const exported = (await audits('WAREHOUSES_BULK_EXPORTED')).filter(
    (a) => a.entity_id === data.batch_id
  );
  assert.equal(exported.length, 1);
  assert.deepEqual((exported[0].new_value as { exported_ids: string[] }).exported_ids, [north.id]);
});
