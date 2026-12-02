import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportHttpFixture } from './export-http.support';

test('AC-COM-05-07 another tenant cannot inspect or download a job', async (t) => {
  const { tenant } = await exportHttpFixture(t);
  const owner = await tenant(),
    other = await tenant();
  const {
    body: { data },
  } = await owner.create().expect(201);
  for (const path of [data.id, data.id + '/download']) {
    const res = await other.get(path).expect(404);
    assert.equal(res.body.error.code, 'EXPORT_NOT_FOUND');
    assert.ok(!JSON.stringify(res.body).includes(owner.email));
  }
});
test('AC-COM-05-12 request and download persist tenant audits with masked metadata', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const owner = await tenant();
  const {
    body: { data },
  } = await owner.create().expect(201);
  // Exercise redaction on download of a job with a legacy free-text filter.
  await prisma.exportJob.updateMany({
    where: { merchant_id: owner.merchantId, id: data.id },
    data: { filters: { role: 'owner@example.test', __unmasked_pii: true } },
  });
  await owner.get(data.id + '/download').expect(200);
  const logs = await prisma.auditLog.findMany({
    where: { merchant_id: owner.merchantId, entity_id: data.id, entity_type: 'export_job' },
  });
  assert.deepEqual(logs.map((l) => l.action).sort(), ['EXPORT_DOWNLOADED', 'EXPORT_REQUESTED']);
  for (const log of logs) {
    assert.equal(log.user_id, owner.userId);
    assert.match(log.ip_address || '', /^[a-f0-9]{64}$/);
    assert.ok(log.new_value);
    assert.ok(!JSON.stringify(log.new_value).includes('owner@example.test'));
  }
  const downloaded = logs.find((l) => l.action === 'EXPORT_DOWNLOADED')!;
  assert.ok(JSON.stringify(downloaded.new_value).includes('o***r@example.test'));
});

test('AC-COM-05-06 the authenticated warehouse role lacks user-export permission', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const actor = await tenant('WAREHOUSE');
  const res = await actor.create().expect(403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
  assert.equal(await prisma.exportJob.count({ where: { merchant_id: actor.merchantId } }), 0);
});
test('AC-COM-05-10 unsupported resource and format return 400 without creating a job', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const owner = await tenant();
  const res = await owner.create({ resource: 'warehouses', format: 'xlsx' }).expect(400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(
    res.body.error.fields.map((f: { code: string }) => f.code),
    ['UNSUPPORTED_RESOURCE', 'UNSUPPORTED_FORMAT']
  );
  assert.equal(await prisma.exportJob.count({ where: { merchant_id: owner.merchantId } }), 0);
});
test('AC-COM-05-11 non-string fields return the canonical 400 field errors', async (t) => {
  const { tenant } = await exportHttpFixture(t);
  const owner = await tenant();
  const res = await owner.create({ resource: [], format: 7 }).expect(400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(
    res.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
    [
      ['resource', 'INVALID_TYPE'],
      ['format', 'INVALID_TYPE'],
    ]
  );
});
