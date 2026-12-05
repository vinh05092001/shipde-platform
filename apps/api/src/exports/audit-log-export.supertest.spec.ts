import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportHttpFixture } from './export-http.support';

const body = { resource: 'audit_logs', format: 'csv' };

test('AC-COM-05-01 AC-COM-05-07 PostgreSQL exports only the session shop log in the list projection', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const owner = await tenant('OWNER');
  const other = await tenant('OWNER');
  const own = await prisma.auditLog.create({
    data: {
      merchant_id: owner.merchantId,
      user_id: owner.userId,
      actor: 'Chủ shop 0912345678',
      action: 'USER_UPDATED',
      entity_type: 'User',
      entity_id: owner.userId,
      old_value: { status: 'ACTIVE', phone: '0912345678' },
      new_value: { status: 'DISABLED' },
      reason: 'Lý do riêng tư',
      ip_address: '10.0.0.9',
    },
  });
  const foreign = await prisma.auditLog.create({
    data: {
      merchant_id: other.merchantId,
      action: 'USER_UPDATED',
      entity_type: 'User',
      entity_id: other.userId,
    },
  });
  const { data } = (await owner.create(body).expect(201)).body;
  assert.equal(data.status, 'completed');
  const ids = data.row_results.map((r: { entity_id: string }) => r.entity_id);
  assert.ok(ids.includes(own.id) && !ids.includes(foreign.id));
  const csv = (await owner.get(data.id + '/download').expect(200)).text;
  assert.ok(csv.includes(own.id) && csv.includes('DISABLED'));
  for (const hidden of ['0912345678', 'Lý do riêng tư', '10.0.0.9', foreign.id])
    assert.ok(!csv.includes(hidden), `${hidden} must not leave the log`);

  const filtered = (
    await owner
      .create({ ...body, filters: { entity_type: 'User', action: 'USER_UPDATED' } })
      .expect(201)
  ).body.data;
  assert.deepEqual(
    filtered.row_results.map((r: { entity_id: string }) => r.entity_id),
    [own.id]
  );
  // Another tenant cannot inspect the job; history lists it for its own audit reader.
  await other.get(data.id).expect(404);
  const history = (await owner.get('?resource=audit_logs').expect(200)).body.data.items;
  assert.deepEqual(
    history.map((item: { id: string }) => item.id),
    [filtered.id, data.id]
  );
});

test('AC-COM-05-06 AC-COM-05-10 a role without audit:view gets 403 and bad filters get 400', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const warehouse = await tenant('WAREHOUSE');
  const res = await warehouse.create(body).expect(403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
  await warehouse.get('?resource=audit_logs').expect(403);
  const owner = await tenant('OWNER');
  const bad = await owner
    .create({
      ...body,
      filters: { from_date: '2026-12-02T00:00:00Z', to_date: '2026-12-01T00:00:00Z' },
    })
    .expect(400);
  assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
  assert.equal(
    await prisma.exportJob.count({
      where: { merchant_id: { in: [warehouse.merchantId, owner.merchantId] } },
    }),
    0
  );
});
