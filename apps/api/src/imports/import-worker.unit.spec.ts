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
    return Buffer.from('code\n"');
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

test('COM-04-01/06: storage reads run outside a transaction and transient failures can be retried', async () => {
  const f = importsFixture();
  let inTransaction = false;
  f.db.$transaction = async (run: Function) => {
    inTransaction = true;
    try {
      return await run(f.db);
    } finally {
      inTransaction = false;
    }
  };
  const read = f.storage.getObject;
  const reads: boolean[] = [];
  f.storage.getObject = async (path) => {
    reads.push(inTransaction);
    if (reads.length === 1) throw new Error('temporary storage failure');
    return read(path);
  };
  const { record } = await f.upload(csv(ROW));
  assert.deepEqual(reads, [false]);
  assert.equal(record.status, 'VALIDATING');
  record.updated_at = new Date(0);
  await f.service.recoverStaleImports();
  assert.deepEqual(reads, [false, false]);
  assert.equal(record.status, 'STAGED');
  assert.equal(f.importRows.rows.length, 1);
});

test('COM-04-06: an unsuccessful claimant cannot fail or finalize another claim', async () => {
  for (const outcome of ['acquisition error', 'bad CSV', 'valid CSV']) {
    const f = importsFixture();
    const update = f.imports.updateMany;
    f.imports.updateMany = (args) => {
      if (args.data.status === 'VALIDATING' && outcome === 'acquisition error')
        throw new Error('db timeout');
      return update(args);
    };
    f.storage.getObject = async () => {
      f.imports.rows[0].updated_at = new Date(Date.now() + 120000);
      return outcome === 'bad CSV' ? Buffer.from('code\n"') : csv(ROW);
    };
    const { record } = await f.upload(csv(ROW));
    assert.equal(
      record.status,
      outcome === 'acquisition error' ? 'UPLOADED' : 'VALIDATING',
      outcome
    );
    assert.equal(f.importRows.rows.length, 0);
    assert.deepEqual(
      f.audits.map((a) => a.action),
      ['IMPORT_UPLOADED']
    );
  }
});

test('COM-04-06: binding a replay key during validation preserves the active claim', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = importsFixture();
  const bytes = csv(ROW);
  const read = f.storage.getObject;
  f.storage.getObject = async (path) => {
    const claimedAt = f.imports.rows[0].updated_at;
    t.mock.timers.tick(500);
    const replay = await f.service.uploadAndProcess(
      f.merchantId,
      f.actor,
      { template_type: 'branches' },
      bytes,
      'branches.csv',
      'text/csv',
      'during-validation'
    );
    assert.equal(replay.statusCode, 200);
    assert.deepEqual(f.imports.rows[0].updated_at, claimedAt);
    return read(path);
  };
  const { record } = await f.upload(bytes);
  await setImmediate();
  assert.equal(record.status, 'STAGED');
  assert.equal(record.idempotency_key, 'during-validation');
});
