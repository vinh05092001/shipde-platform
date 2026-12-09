import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { BRANCH_HEADER, capabilities, csv, importsFixture } from './imports-fixture.test';

test('COM-04-01: the branch CSV template downloads and an upload is stored privately, hashed and staged', async () => {
  const { service, upload, objects, audits } = importsFixture();
  const template = service.getTemplate('branches', 'csv');
  assert.equal(template.mimeType, 'text/csv');
  assert.equal(template.buffer.toString('utf8').split('\r\n')[0], BRANCH_HEADER);

  const bytes = csv('BR-1,Branch One,active,true,An,0901234567,1 Le Loi,Ben Nghe,Quan 1,HCM');
  const result = await upload(bytes);
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(result.statusCode, 202);
  assert.equal(result.data.import.file_hash, hash);
  assert.equal(result.data.import.revision, 1);
  assert.match(
    result.record.storage_path,
    new RegExp(`^mem://imports/tenant-a/branches/rev1_${hash}_[0-9a-f-]{36}[.]dat$`)
  );
  assert.deepEqual(objects.get(result.record.storage_path), bytes);
  assert.equal(result.record.status, 'STAGED');
  assert.deepEqual(
    audits.map((a) => a.action),
    ['IMPORT_UPLOADED', 'IMPORT_VALIDATED']
  );
});

test('COM-04-02: oversize, wrong-type, malware and deferred-format files are rejected before staging', async () => {
  const { service, upload, imports, objects } = importsFixture();
  const rejects = (run: () => unknown, code: string) =>
    assert.rejects(async () => run(), { status: 400, code });

  await rejects(() => upload(Buffer.alloc(5000, 'a')), 'FILE_TOO_LARGE');
  await rejects(
    () => upload(csv('BR-1,B,active'), { mime: 'application/pdf' }),
    'INVALID_FILE_TYPE'
  );
  await rejects(() => upload(csv('BR-1,B,active'), { name: 'branches.xlsx' }), 'INVALID_FILE_TYPE');
  await rejects(() => upload(csv('BR-1,<script>alert(1)</script>,active')), 'MALWARE_DETECTED');
  await rejects(() => service.getTemplate('branches', 'xlsx'), 'INVALID_FILE_TYPE');
  await rejects(() => service.getTemplate('orders', 'csv'), 'INVALID_TEMPLATE_TYPE');
  await rejects(
    () =>
      service.uploadAndProcess(
        'tenant-a',
        {} as never,
        { template_type: 'orders' },
        csv('WH-1,W'),
        'w.csv',
        'text/csv'
      ),
    'INVALID_TEMPLATE_TYPE'
  );
  assert.equal(imports.rows.length, 0);
  assert.equal(objects.size, 0);
});

test('COM-04-01: a private-storage failure creates neither an import nor an audit', async () => {
  const { upload, imports, audits, storage } = importsFixture();
  storage.putObject = async () => {
    throw new Error('s3 down at internal-host:9000');
  };
  await assert.rejects(
    () => upload(csv('BR-1,Branch One,active')),
    (err: any) =>
      err.code === 'STORAGE_ERROR' &&
      err.getResponse().error.message === 'Không thể lưu trữ tệp tin tải lên'
  );
  assert.equal(imports.rows.length, 0);
  assert.equal(audits.length, 0);
});

test('COM-04-01/02: staging requires a recorded scanner verdict and fails closed without one', async () => {
  const off = importsFixture({ MALWARE_SCANNER_ENABLED: false });
  await assert.rejects(() => off.upload(csv('BR-1,Branch One,active')), {
    status: 503,
    code: 'MALWARE_SCANNER_UNAVAILABLE',
  });
  assert.equal(off.imports.rows.length, 0);

  const on = importsFixture();
  await on.upload(csv('BR-1,Branch One,active'));
  const uploaded = on.audits.find((a) => a.action === 'IMPORT_UPLOADED');
  assert.deepEqual(uploaded?.new_value.malware_scan, {
    verdict: 'CLEAN',
    scanner: 'shipde-signature-scan',
    scanner_version: '1',
  });
});

test('FEAT-ADM-06 without BULK_IMPORT an upload is refused before anything is stored', async () => {
  capabilities.disable('BULK_IMPORT');
  try {
    const { upload, imports, audits, objects } = importsFixture();
    await assert.rejects(() => upload(csv('BR-1,Branch One,active')), {
      status: 403,
      code: 'CAPABILITY_DISABLED',
    });
    assert.deepEqual([imports.rows.length, audits.length, objects.size], [0, 0, 0]);
  } finally {
    capabilities.reset();
  }
});
