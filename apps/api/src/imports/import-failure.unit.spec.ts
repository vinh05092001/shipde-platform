import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csv, importsFixture } from './imports-fixture.test';

const ROW = 'BR-1,Branch One,active,true,An,0901234567,1 Le Loi,Ben Nghe,Quan 1,HCM';
const missing = () => Object.assign(new Error('gone'), { name: 'NoSuchKey' });

test('COM-04-06: a missing stored object fails the import instead of leaving it VALIDATING', async () => {
  const f = importsFixture();
  f.storage.getObject = async () => {
    throw missing();
  };
  const { record } = await f.upload(csv(ROW));
  assert.equal(record.status, 'FAILED');
  assert.equal(record.control_totals.error_code, 'STORAGE_OBJECT_MISSING');
});

test('COM-04-06: re-sending the file after a failure stages a new revision', async () => {
  const f = importsFixture();
  const read = f.storage.getObject;
  f.storage.getObject = async () => {
    throw missing();
  };
  const first = await f.upload(csv(ROW));
  assert.equal(first.record.status, 'FAILED');
  f.storage.getObject = read;
  const second = await f.upload(csv(ROW));
  assert.notEqual(second.record.id, first.record.id);
  assert.equal(second.record.status, 'STAGED');
});

test('COM-04-06: a transient failure is retried, but fails terminally past the age bound', async () => {
  const f = importsFixture();
  f.storage.getObject = async () => {
    throw new Error('temporary storage failure');
  };
  const { record } = await f.upload(csv(ROW));
  assert.equal(record.status, 'VALIDATING');
  record.created_at = new Date(Date.now() - 2 * 60 * 60 * 1000);
  record.updated_at = new Date(0);
  await f.service.recoverStaleImports();
  assert.equal(record.status, 'FAILED');
  assert.equal(record.control_totals.error_code, 'PROCESSING_TIMEOUT');
});
