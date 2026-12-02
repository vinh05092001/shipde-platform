import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PERMISSIONS_KEY } from '../rbac/rbac.guard';
import { ImportsController } from './imports.controller';
import { calls, csv, importsFixture } from './imports-fixture.test';

const ROW = 'BR-1,Branch One,active,true,An,,1 Le Loi,Ben Nghe,Quan 1,HCM';

test('COM-04-07: every import mutation and child-row query carries the tenant predicate', async () => {
  const f = importsFixture();
  const { record } = await f.upload(csv(ROW));
  await f.upload(csv(ROW), { key: 'second-key' });
  await f.service.getImportDetail(record.id, f.merchantId);
  await f.service.listImportRows(record.id, f.merchantId, {});
  await f.service.exportIssuesCsv(record.id, f.merchantId);
  await f.service.promoteImport(record.id, f.actor, 'corr-tenant');
  const rowCalls = calls.filter((c) => c.model === 'row');
  const importWrites = calls.filter((c) => c.model === 'imp' && c.op.startsWith('update'));
  assert.ok(rowCalls.length >= 4 && importWrites.length >= 2);
  for (const c of rowCalls) {
    assert.deepEqual(c.where.import, { merchant_id: f.merchantId }, `${c.op} on import rows`);
  }
  for (const c of importWrites) {
    assert.equal(c.where.merchant_id, f.merchantId, `${c.op} on imports`);
  }
});

test('COM-04-07: all import routes require iam:shop_config', () => {
  const routes = [
    'downloadTemplate',
    'uploadImport',
    'getImportDetail',
    'listImportRows',
    'exportIssues',
    'listImports',
    'promoteImport',
  ] as const;
  for (const name of routes) {
    const handler = ImportsController.prototype[name];
    assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, handler), ['iam:shop_config'], name);
  }
});

test('COM-04-06/07: a replay alias in another tenant cannot prevent an independent upload', async () => {
  const f = importsFixture();
  const first = await f.upload(csv(ROW), { key: 'first' });
  await f.upload(csv(ROW), { key: 'shared' });
  const tenant = 'tenant-b';
  const second = await f.service.uploadAndProcess(
    tenant,
    { ...f.actor, merchantId: tenant },
    { template_type: 'branches' },
    csv(ROW),
    'branches.csv',
    'text/csv',
    'shared'
  );
  assert.equal(second.statusCode, 202);
  assert.notEqual(second.data.import.id, first.record.id);
  for (const read of [
    () => f.service.getImportDetail(first.record.id, tenant),
    () => f.service.listImportRows(first.record.id, tenant, {}),
    () => f.service.exportIssuesCsv(first.record.id, tenant),
  ])
    await assert.rejects(read, { status: 404, code: 'IMPORT_NOT_FOUND' });
  const list = await f.service.listImports(tenant, {});
  assert.deepEqual(
    list.data.map((i) => i.id),
    [second.data.import.id]
  );
});
