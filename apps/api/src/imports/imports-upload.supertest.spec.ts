import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { narrowOwner } from '../../test-support/scoped-owner';
import {
  BRANCH_HEADER,
  startImportsSuite,
  type ImportsSuite,
} from './imports.supertest-support.spec';

let suite: ImportsSuite;
before(async () => {
  suite = await startImportsSuite();
});
after(() => suite?.close());

const row = (code: string, name: string, phone = '0901234567') =>
  `${code},${name},active,false,An,${phone},1 Le Loi,Ben Nghe,Quan 1,HCM`;

test('COM-04-01: downloads both CSV templates and rejects unsupported formats and templates', async () => {
  const auth = `Bearer ${suite.owner.token}`;
  const csv = await suite
    .http()
    .get('/api/v1/imports/templates/branches')
    .set('Authorization', auth);
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.equal(csv.text.split('\r\n')[0], BRANCH_HEADER);
  const warehouse = await suite
    .http()
    .get('/api/v1/imports/templates/warehouses')
    .set('Authorization', auth);
  assert.equal(warehouse.status, 200);
  assert.match(warehouse.headers['content-type'], /text\/csv/);
  assert.match(warehouse.text, /WH-HCM-01/);
  for (const url of ['templates/branches?format=xlsx', 'templates/orders']) {
    const res = await suite.http().get(`/api/v1/imports/${url}`).set('Authorization', auth);
    assert.equal(res.status, 400);
  }
});

test('COM-04-01: an upload is accepted, stored, audited and staged', async () => {
  const code = `BR-UP-${suite.suffix}`;
  const correlationId = randomUUID();
  const res = await suite.upload(suite.owner.token, [row(code, 'Upload Branch')], {
    correlationId,
  });
  assert.equal(res.status, 202);
  const staged = await suite.settled(res.body.data.import.id, suite.owner.token);
  assert.equal(staged.status, 'STAGED');
  assert.match(staged.storage_path, /^s3:\/\//);
  assert.match(staged.file_hash, /^[0-9a-f]{64}$/);
  const audit = await suite.prisma.auditLog.findFirstOrThrow({
    where: { merchant_id: suite.merchantId, action: 'IMPORT_UPLOADED', entity_id: staged.id },
  });
  assert.equal(audit.user_id, suite.owner.userId);
  assert.equal(audit.reason, `correlation_id:${correlationId}`);
});

test('COM-04-01/05/07: warehouse CSV stages separately and requires warehouse scope to promote', async () => {
  const auth = `Bearer ${suite.owner.token}`;
  const result = await suite
    .http()
    .post('/api/v1/imports/upload')
    .set('Authorization', auth)
    .send({
      template_type: 'warehouses',
      file_name: 'warehouses.csv',
      content: [
        BRANCH_HEADER,
        `WH-${suite.suffix},Kho thử nghiệm,active,false,Quản lý kho,0901234567,12 Đường số 1,,Tân Bình,HCM`,
      ].join('\n'),
    });
  assert.equal(result.status, 202);
  const staged = await suite.settled(result.body.data.import.id, suite.owner.token);
  assert.equal(staged.template_type, 'warehouses');
  assert.equal(staged.status, 'STAGED');
  const warehouses = await suite
    .http()
    .get('/api/v1/imports?template_type=warehouses')
    .set('Authorization', auth);
  assert.equal(warehouses.status, 200);
  assert.deepEqual(
    warehouses.body.data.map((item: { id: string }) => item.id),
    [staged.id]
  );
  const branches = await suite.http().get('/api/v1/imports').set('Authorization', auth);
  assert.equal(branches.status, 200);
  assert.ok(
    branches.body.data.every((item: { template_type: string }) => item.template_type === 'branches')
  );
  // The system Owner is shop-wide; a full-permission custom role holds it to its empty scopes.
  const user = { id: suite.owner.userId, merchant_id: suite.merchantId };
  await narrowOwner(suite.prisma, suite.merchantId, suite.owner.userId);
  try {
    const promote = await suite
      .http()
      .post(`/api/v1/imports/${staged.id}/promote`)
      .set('Authorization', auth);
    assert.equal(promote.status, 403);
    assert.equal(promote.body.error.code, 'SCOPE_UNAUTHORIZED');
  } finally {
    await suite.prisma.user.update({ where: user, data: { custom_role_id: null } });
  }
});

test('COM-04-02: rejects unsupported file types, unknown templates and malware', async () => {
  const auth = `Bearer ${suite.owner.token}`;
  const bodies = [
    { template_type: 'branches', file_name: 'branches.xlsx', content: BRANCH_HEADER },
    { template_type: 'orders', file_name: 'w.csv', content: BRANCH_HEADER },
    {
      template_type: 'branches',
      file_name: 'b.csv',
      content: `${BRANCH_HEADER}\n<script>x</script>`,
    },
  ];
  for (const body of bodies) {
    const res = await suite
      .http()
      .post('/api/v1/imports/upload')
      .set('Authorization', auth)
      .send(body);
    assert.equal(res.status, 400);
  }
  assert.equal(
    await suite.prisma.import.count({
      where: { merchant_id: suite.merchantId, file_name: 'b.csv' },
    }),
    0
  );
});

test('COM-04-03/05: row errors block the import and durable rows paginate with matching totals', async () => {
  const code = `BR-ER-${suite.suffix}`;
  const res = await suite.upload(suite.owner.token, [
    row(code, 'Valid Row'),
    row('', 'No Code'),
    row(`${code}-2`, 'Bad Phone', '123'),
  ]);
  const blocked = await suite.settled(res.body.data.import.id, suite.owner.token);
  assert.equal(blocked.status, 'BLOCKED');
  assert.deepEqual(
    [blocked.total_rows, blocked.valid_rows, blocked.error_rows, blocked.warning_rows],
    [3, 1, 2, 0]
  );
  const auth = `Bearer ${suite.owner.token}`;
  const rows = await suite
    .http()
    .get(`/api/v1/imports/${blocked.id}/rows?status=ERROR&page=1&limit=1`)
    .set('Authorization', auth);
  assert.equal(rows.status, 200);
  assert.equal(rows.body.meta.total, 2);
  assert.equal(rows.body.data.length, 1);
  assert.equal(rows.body.data[0].issues[0].code, 'MISSING_SCOPE_IDENTIFIER');
  const issues = await suite
    .http()
    .get(`/api/v1/imports/${blocked.id}/issues/export`)
    .set('Authorization', auth);
  assert.equal(issues.status, 200);
  assert.match(issues.text, /INVALID_PHONE_FORMAT/);
  const promote = await suite
    .http()
    .post(`/api/v1/imports/${blocked.id}/promote`)
    .set('Authorization', auth);
  assert.equal(promote.status, 400);
  assert.equal(promote.body.error.code, 'IMPORT_BLOCKED');
});

test('COM-04-06: a checksum replay returns the original import and a reused key with new content conflicts', async () => {
  const lines = [row(`BR-RP-${suite.suffix}`, 'Replay Branch')];
  const first = await suite.upload(suite.owner.token, lines, { key: `k1-${suite.suffix}` });
  const staged = await suite.settled(first.body.data.import.id, suite.owner.token);
  const replay = await suite.upload(suite.owner.token, lines, { key: `k2-${suite.suffix}` });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.import.id, staged.id);
  assert.equal(replay.body.data.preview_rows.length, 1);
  assert.equal(
    await suite.prisma.import.count({
      where: { merchant_id: suite.merchantId, file_hash: staged.file_hash },
    }),
    1
  );
  const conflict = await suite.upload(suite.owner.token, [row(`BR-RQ-${suite.suffix}`, 'Other')], {
    key: `k2-${suite.suffix}`,
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
});

test('COM-04-06/07: import reads, writes and replay keys respect the session tenant and permission', async () => {
  const lines = [row('ISO-1', 'Isolation Branch')];
  const shared = 'shared-' + suite.suffix;
  const first = await suite.upload(suite.owner.token, lines, { key: 'original-' + suite.suffix });
  assert.equal(first.status, 202);
  const id = first.body.data.import.id;
  await suite.settled(id, suite.owner.token);
  assert.equal((await suite.upload(suite.owner.token, lines, { key: shared })).status, 200);

  const auth = 'Bearer ' + suite.foreignOwner.token;
  for (const suffix of ['', '/rows', '/issues/export']) {
    const response = await suite
      .http()
      .get('/api/v1/imports/' + id + suffix)
      .set('Authorization', auth);
    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'IMPORT_NOT_FOUND');
  }
  const second = await suite.upload(suite.foreignOwner.token, lines, { key: shared });
  assert.equal(second.status, 202);
  const ownId = second.body.data.import.id;
  assert.notEqual(ownId, id);
  await suite.settled(ownId, suite.foreignOwner.token);
  const list = await suite.http().get('/api/v1/imports').set('Authorization', auth);
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.body.data.map((item: { id: string }) => item.id),
    [ownId]
  );

  const template = await suite
    .http()
    .get('/api/v1/imports/templates/branches')
    .set('Authorization', 'Bearer ' + suite.staff.token);
  const deniedUpload = await suite.upload(suite.staff.token, lines);
  for (const denied of [template, deniedUpload]) {
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
  }
});
