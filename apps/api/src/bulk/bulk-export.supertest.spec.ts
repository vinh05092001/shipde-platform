import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { BulkActionResponseData } from '@shipde/contracts';
import { startBulkSuite, type BulkSuite } from './bulk.supertest-support.spec';

type ExportData = BulkActionResponseData & { csv: string };
const HEADER =
  'id,full_name_masked,email_masked,phone_masked,role,status,store_scopes,warehouse_scopes,created_at';

let suite: BulkSuite;
let admin: { id: string; token: string };
before(async () => {
  suite = await startBulkSuite();
  const role = await suite.prisma.role.create({
    data: {
      merchant_id: suite.merchantId,
      name: 'Bulk export admin',
      permissions: { create: [{ permission: { connect: { code: 'iam:manage_users' } } }] },
    },
  });
  const user = await suite.createUser({
    store_scopes: ['branch-north'],
    warehouse_scopes: ['wh-north'],
  });
  await suite.prisma.user.update({
    where: { merchant_id: suite.merchantId, id: user.id },
    data: { custom_role_id: role.id },
  });
  admin = { id: user.id, token: await suite.createSession(user) };
});
after(() => suite?.close());

async function exportUsers(ids: string[], token: string, key?: string): Promise<ExportData> {
  const req = suite.post(token);
  if (key) req.set('Idempotency-Key', key);
  const res = await req.send({ entity_type: 'users', action: 'export_csv', ids }).expect(200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  return res.body.data;
}

const exportAudits = (entity_id: string) =>
  suite.prisma.auditLog.findMany({
    where: { merchant_id: suite.merchantId, action: 'USERS_BULK_EXPORTED', entity_id },
  });

test('AC-COM-03-12 exports masked, formula-safe RFC 4180 rows and changes nothing', async () => {
  const target = await suite.createUser({ phone: `09${randomInt(10_000_000, 100_000_000)}` });
  await suite.prisma.user.update({
    where: { merchant_id: suite.merchantId, id: target.id },
    data: { full_name: '=cmd|"/c calc"!A0, Nguyễn' },
  });
  const before = await suite.prisma.user.findUniqueOrThrow({ where: { id: target.id } });
  const data = await exportUsers([target.id], suite.ownerToken);

  assert.deepEqual(data.succeeded_ids, [target.id]);
  const lines = data.csv.split('\r\n');
  assert.deepEqual([lines[0], lines.length], [HEADER, 3]);
  const row = lines[1];
  assert.ok(row.startsWith(`${target.id},'=*** c*** N***,`));
  assert.doesNotMatch(row, /cmd|calc|Nguy/);
  assert.ok(!row.includes(before.email ?? '-'));
  assert.ok(!row.includes(before.phone ?? '-'));
  assert.match(row, /,b\*{4}[0-9a-f]@example\.invalid,09\d\*{4}\d{3},OPS_CSKH,active,\*,\*,/);

  const after = await suite.prisma.user.findUniqueOrThrow({ where: { id: target.id } });
  assert.deepEqual(after, before);
  const audits = await exportAudits(data.batch_id);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].user_id, suite.owner.id);
  assert.equal(audits[0].entity_id, data.batch_id);
  assert.deepEqual((audits[0].new_value as { exported_user_ids: string[] }).exported_user_ids, [
    target.id,
  ]);
  assert.doesNotMatch(JSON.stringify(audits), /example\.invalid|calc|Nguy/);
});

test('AC-COM-03-03 a foreign user is not found and never exported', async () => {
  const foreign = await suite.createUser({ tenant: suite.otherMerchantId });
  const data = await exportUsers([foreign.id, randomUUID()], suite.ownerToken);
  assert.deepEqual(
    data.results.map((item) => item.error?.code),
    ['ITEM_NOT_FOUND', 'ITEM_NOT_FOUND']
  );
  assert.deepEqual(data.results[0].error, data.results[1].error);
  assert.equal(data.csv, `${HEADER}\r\n`);
  assert.ok(!data.csv.includes(foreign.id));
});

test('AC-COM-03-05 and 06 a keyed replay re-checks the current scope', async () => {
  const north = await suite.createUser({
    store_scopes: ['branch-north'],
    warehouse_scopes: ['wh-north'],
  });
  const south = await suite.createUser({
    store_scopes: ['branch-south'],
    warehouse_scopes: ['wh-north'],
  });
  const key = `export-${randomUUID()}`;
  const first = await exportUsers([north.id, south.id], admin.token, key);
  assert.deepEqual(first.succeeded_ids, [north.id]);
  assert.equal(first.results[1].error?.code, 'SCOPE_FORBIDDEN');
  const batch = await suite.prisma.bulkActionBatch.findFirstOrThrow({
    where: { merchant_id: suite.merchantId, idempotency_key: key },
  });
  assert.doesNotMatch(JSON.stringify(batch.results), /"csv"|example\.invalid/);

  await suite.prisma.user.update({
    where: { merchant_id: suite.merchantId, id: north.id },
    data: { store_scopes: ['branch-east'] },
  });
  const replay = await exportUsers([south.id, north.id], admin.token, key);
  assert.equal(replay.batch_id, first.batch_id);
  assert.deepEqual(replay.succeeded_ids, []);
  assert.deepEqual(replay.failed_ids, [north.id, south.id]);
  assert.equal(replay.csv, `${HEADER}\r\n`);
  const audits = await exportAudits(first.batch_id);
  const replays = audits.map((audit) => (audit.new_value as { replay: boolean }).replay);
  assert.deepEqual(replays.sort(), [false, true]);
});
