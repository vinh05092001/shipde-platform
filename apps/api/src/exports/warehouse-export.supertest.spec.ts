import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { narrowOwner } from '../../test-support/scoped-owner';
import { exportHttpFixture } from './export-http.support';

const body = { resource: 'warehouses', format: 'csv' };

async function setup(t: TestContext, scopes: (ids: string[], codes: string[]) => string[]) {
  const { tenant, prisma } = await exportHttpFixture(t);
  const owner = await tenant('OWNER', []);
  const other = await tenant();
  const tag = randomUUID().slice(0, 8);
  // Every warehouse has its own phone, so a leaked out-of-scope row is visible in the file.
  const add = (merchantId: string, code: string, phone: string) =>
    prisma.warehouse.create({
      data: {
        merchant_id: merchantId,
        name: 'Kho ' + code,
        code,
        contact_name: 'Kho',
        contact_phone: phone,
        address_line: '1 Lê Lợi',
        district: 'Q1',
        city: 'HCM',
        address_json: {},
      },
    });
  const own = [];
  for (const n of [1, 2, 3])
    own.push(await add(owner.merchantId, `WH-${tag}-${n}`, `09${n}0000000`));
  // Another tenant's warehouse shares the first code; its id is also put in the scope list.
  const foreign = await add(other.merchantId, own[0].code, '0940000000');
  // The system Owner is shop-wide; a custom role with every permission (pii:unmask included)
  // holds the fixture Owner to the stored scopes under test.
  await narrowOwner(prisma, owner.merchantId, owner.userId);
  await prisma.user.update({
    where: { id: owner.userId },
    data: {
      warehouse_scopes: scopes(
        [...own, foreign].map((w) => w.id),
        own.map((w) => w.code)
      ),
    },
  });
  return { prisma, owner, other, own, foreign };
}

test('AC-COM-05-05 PostgreSQL applies id and code scopes inside the session tenant', async (t) => {
  const { owner, own, foreign } = await setup(t, (ids, codes) => [codes[0], ids[1], ids[3]]);
  const {
    body: { data },
  } = await owner.create(body).expect(201);
  assert.deepEqual(
    data.row_results.map(
      (r: { entity_id?: string; error_code?: string }) => r.entity_id ?? r.error_code
    ),
    [own[0].id, own[1].id, 'SCOPE_FORBIDDEN']
  );
  const csv = (await owner.get(data.id + '/download').expect(200)).text;
  assert.ok(csv.includes(own[0].id) && csv.includes(own[1].id));
  // OWNER holds pii:unmask (AC-COM-05-13), so in-scope phones are plaintext; masking is unit-tested.
  assert.ok(csv.includes(own[0].contact_phone) && csv.includes(own[1].contact_phone));
  for (const leaked of [
    own[2].id,
    own[2].code,
    own[2].contact_phone,
    foreign.id,
    foreign.contact_phone,
  ]) {
    assert.ok(!csv.includes(leaked), 'out-of-scope value in CSV: ' + leaked);
  }
});

test('AC-COM-05-05 PostgreSQL exports no warehouse for an empty scope', async (t) => {
  const { owner, own } = await setup(t, () => []);
  const {
    body: { data },
  } = await owner.create(body).expect(201);
  assert.equal(data.succeeded_rows, 0);
  assert.equal(data.failed_rows, 3);
  const csv = (await owner.get(data.id + '/download').expect(200)).text;
  assert.ok(!own.some((w) => csv.includes(w.id) || csv.includes(w.code)));
});

test('AC-COM-05-07 warehouse exports deny cross-tenant probes and narrowed scopes', async (t) => {
  const { prisma, owner, other, own } = await setup(t, (_ids, codes) => codes);
  const {
    body: { data },
  } = await owner.create(body).expect(201);
  for (const path of [data.id, data.id + '/download']) {
    const res = await other.get(path).expect(404);
    assert.equal(res.body.error.code, 'EXPORT_NOT_FOUND');
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.ok(!JSON.stringify(res.body).includes(own[0].code));
  }
  await prisma.user.update({
    where: { id: owner.userId },
    data: { warehouse_scopes: [own[0].code] },
  });
  const denied = await owner.get(data.id + '/download').expect(403);
  assert.equal(denied.body.error.code, 'SCOPE_FORBIDDEN');
  assert.equal(denied.body.meta.correlation_id, denied.headers['x-correlation-id']);
  const downloads = await prisma.auditLog.count({
    where: { merchant_id: owner.merchantId, entity_id: data.id, action: 'EXPORT_DOWNLOADED' },
  });
  assert.equal(downloads, 0);
});
