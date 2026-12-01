import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { AppConfig } from '@shipde/config';
import { StorageService } from '../storage/storage.service';
import { csv, importsFixture } from './imports-fixture.test';

const ROW = 'BR-1,Branch One,active,true,An,0901234567,1 Le Loi,Ben Nghe,Quan 1,HCM';

test('ADR-005: an S3 write failure fails the upload instead of falling back to local disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'com04-storage-'));
  process.env.LOCAL_STORAGE_DIR = dir;
  try {
    const storage = new StorageService({ S3_BUCKET: 'private' } as AppConfig);
    storage.getClient = () =>
      ({
        send: async () => {
          throw new Error('S3 unavailable');
        },
      }) as never;
    await assert.rejects(storage.putObject('imports/t/a.dat', Buffer.from('x')));
    assert.deepEqual(fs.readdirSync(dir), [], 'no bytes may land on process-local disk');
  } finally {
    delete process.env.LOCAL_STORAGE_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H2: each attempt gets its own object, and compensation never deletes a committed object', async () => {
  const f = importsFixture();
  const keys: string[] = [];
  const put = f.storage.putObject;
  f.storage.putObject = async (key: string, body: Buffer) => {
    keys.push(key);
    return put(key, body);
  };
  // First attempt: the commit outcome is uncertain (the record exists, then an error surfaces).
  const create = f.imports.create;
  f.imports.create = (args: any) => {
    f.imports.create = create;
    create(args);
    throw new Error('connection reset during commit');
  };
  const bytes = csv(ROW);
  await assert.rejects(f.upload(bytes));
  const committed = f.imports.rows[0];
  assert.ok(f.objects.has(committed.storage_path), 'a committed import keeps its object');
  // A retry of the same bytes and revision writes a distinct key.
  f.imports.rows.length = 0;
  await f.upload(bytes);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test('COM-04-01: a lost PUT acknowledgement leaves no unreferenced private upload', async () => {
  const f = importsFixture();
  const put = f.storage.putObject;
  f.storage.putObject = async (key, body) => {
    await put(key, body);
    throw new Error('acknowledgement lost');
  };
  await assert.rejects(f.upload(csv(ROW)), { code: 'STORAGE_ERROR' });
  assert.equal(f.imports.rows.length, 0);
  assert.equal(f.objects.size, 0);
});
