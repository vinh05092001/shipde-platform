import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportHttpFixture } from './export-http.support';

test('AC-COM-05-18 AC-COM-05-19 PostgreSQL lists the tenant history newest first across pages', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const owner = await tenant('OWNER');
  const other = await tenant('OWNER');
  const ids: string[] = [];
  for (const body of [
    { resource: 'users', format: 'csv' },
    { resource: 'warehouses', format: 'csv' },
    { resource: 'users', format: 'csv', filters: { status: 'active' } },
  ])
    ids.push((await owner.create(body).expect(201)).body.data.id);
  const foreign = (await other.create().expect(201)).body.data.id;
  const expired = (await owner.create().expect(201)).body.data.id;
  await prisma.exportJob.update({
    where: { id: expired },
    data: { expires_at: new Date(Date.now() - 1000) },
  });

  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor ? '?limit=1&cursor=' + encodeURIComponent(cursor) : '?limit=1';
    const res = await owner.get(query).expect(200);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.ok(res.body.data.items.length <= 1);
    for (const item of res.body.data.items) {
      assert.equal(item.row_results, undefined);
      assert.equal(item.metadata, undefined);
      seen.push(item.id);
    }
    cursor = res.body.data.next_cursor;
  } while (cursor);
  assert.deepEqual(seen, [...ids].reverse(), 'newest first, no gap or repeat, expired omitted');
  assert.ok(!seen.includes(foreign));

  const warehouses = await owner.get('?resource=warehouses').expect(200);
  assert.deepEqual(
    warehouses.body.data.items.map((i: { id: string }) => i.id),
    [ids[1]]
  );
  const foreignView = await other.get('').expect(200);
  assert.deepEqual(
    foreignView.body.data.items.map((i: { id: string }) => i.id),
    [foreign]
  );
});

test('AC-COM-05-06 AC-COM-05-19 history refuses a member without export permission and a foreign cursor', async (t) => {
  const { tenant } = await exportHttpFixture(t);
  const owner = await tenant('OWNER');
  const other = await tenant('OWNER');
  const clerk = await tenant('WAREHOUSE');
  await owner.create().expect(201);
  await owner.create().expect(201);
  const denied = await clerk.get('').expect(403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');
  assert.equal(denied.body.meta.correlation_id, denied.headers['x-correlation-id']);
  const page = await owner.get('?limit=1').expect(200);
  const cursor = encodeURIComponent(page.body.data.next_cursor);
  const probe = await other.get('?limit=1&cursor=' + cursor).expect(400);
  assert.equal(probe.body.error.code, 'VALIDATION_ERROR');
  await owner.get('?merchant_id=' + other.merchantId).expect(400);
});
