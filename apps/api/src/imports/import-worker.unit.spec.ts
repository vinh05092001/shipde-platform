import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { csv, importsFixture } from './imports-fixture.test';

const ROW = 'BR-1,Branch One,active,true,An,0901234567,1 Le Loi,Ben Nghe,Quan 1,HCM';

test('H3: a failing worker never overwrites a result another worker committed meanwhile', async () => {
  const f = importsFixture();
  const rec = () => f.imports.rows[0];
  let failing = false;
  let raced = false;
  // The other worker commits STAGED as soon as the failure path touches the import.
  const race = () => {
    if (failing && !raced) {
      raced = true;
      rec().status = 'STAGED';
    }
  };
  const { findFirst, update, updateMany } = f.imports;
  f.imports.findFirst = (args: any) => {
    const hit = findFirst(args);
    const snapshot = hit && { ...hit };
    race();
    return snapshot;
  };
  f.imports.update = (args: any) => (race(), update(args));
  f.imports.updateMany = (args: any) => (race(), updateMany(args));
  f.storage.getObject = async () => {
    failing = true;
    throw new Error('read timeout');
  };
  await f.upload(csv(ROW));
  assert.equal(raced, true);
  assert.equal(rec().status, 'STAGED');
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['IMPORT_UPLOADED']
  );
});

test('H4: a stranded UPLOADED import is claimed as VALIDATING and finished without any client read', async () => {
  const f = importsFixture();
  const statuses: string[] = [];
  const { updateMany } = f.imports;
  f.imports.updateMany = (args: any) => {
    if (args.data?.status) statuses.push(args.data.status);
    return updateMany(args);
  };
  const old = new Date(Date.now() - 10 * 60 * 1000);
  f.objects.set('mem://stranded', csv(ROW));
  f.imports.rows.push({
    id: 'imp-stranded',
    merchant_id: f.merchantId,
    template_type: 'branches',
    storage_path: 'mem://stranded',
    status: 'UPLOADED',
    revision: 1,
    created_at: old,
    updated_at: old,
  });
  await (f.service as any).recoverStaleImports();
  await setImmediate();
  assert.equal(f.imports.rows[0].status, 'STAGED');
  assert.deepEqual(statuses, ['VALIDATING', 'STAGED']);
});
