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

test('COM-04-07: all six import routes require iam:shop_config', () => {
  const routes = [
    'downloadTemplate',
    'uploadImport',
    'getImportDetail',
    'listImportRows',
    'exportIssues',
    'listImports',
  ] as const;
  for (const name of routes) {
    const handler = ImportsController.prototype[name];
    assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, handler), ['iam:shop_config'], name);
  }
});
