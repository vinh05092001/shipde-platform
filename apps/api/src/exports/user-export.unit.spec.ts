import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { alice, capabilities, fixture } from './user-export.fixture';
import { CanonicalApiException } from '../auth/auth.service';
import { ExportsController } from './exports.controller';
import type { Request, Response } from 'express';
import type { RbacService } from '../rbac/rbac.service';

test('AC-COM-05-01 creates a completed export with its actual rows and metadata', async () => {
  const f = fixture(['iam:manage_users']);
  const { data } = await f.create();
  assert.equal(data.status, 'completed');
  assert.equal(data.resource, 'users');
  assert.equal(data.format, 'csv');
  assert.equal(data.total_rows, 2);
  assert.equal(data.succeeded_rows, 2);
  assert.equal(data.processed_rows, 2);
  assert.equal(data.failed_rows, 0);
  assert.equal(data.metadata?.total_rows, 2);
  assert.deepEqual(
    data.row_results,
    ['u-1', 'u-2'].map((entity_id, i) => ({ row_index: i + 1, entity_id, status: 'succeeded' }))
  );
  assert.equal(data.download_url, '/api/v1/exports/' + data.id + '/download');
  assert.equal(data.checksum_sha256, createHash('sha256').update(f.job()!.file_data).digest('hex'));
  assert.equal(f.audits[0].action, 'EXPORT_REQUESTED');
});

test('AC-COM-05-02 produces escaped RFC 4180 user CSV with BOM, metadata and masked identifiers', async () => {
  const f = fixture(['iam:manage_users']);
  const { data } = await f.create();
  const { fileBuffer } = await f.download(data.id);
  assert.deepEqual([...fileBuffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = fileBuffer.subarray(3).toString('utf8');
  assert.ok(csv.includes('# --- SHIP DE EXPORT METADATA ---\r\n'));
  assert.ok(csv.includes('# Export ID: ' + data.id));
  assert.ok(csv.includes('# Data Payload Checksum (SHA-256): ' + data.metadata!.checksum_sha256));
  assert.ok(csv.includes('User ID,Họ và tên,Email,Số điện thoại,Vai trò,Trạng thái,Ngày tạo\r\n'));
  assert.ok(csv.includes('"Trần ""Bão"", Cường",o***r@shopde.test,091****678'));
  assert.ok(csv.includes('"Dòng một\nDòng hai"'));
  assert.ok(!csv.includes(alice.email) && !csv.includes(alice.phone));
});
test('AC-COM-05-06 denies creation before writing a job or audit', async () => {
  const f = fixture([]);
  await assert.rejects(
    f.create,
    (err) =>
      err instanceof CanonicalApiException && err.getStatus() === 403 && err.code === 'FORBIDDEN'
  );
  assert.equal(f.job(), undefined);
  assert.deepEqual(f.audits, []);
});
test('AC-COM-05-13 permits plaintext email and phone with pii:unmask', async () => {
  const f = fixture(['iam:manage_users', 'pii:unmask']);
  const { data } = await f.create();
  const { fileBuffer } = await f.download(data.id);
  const csv = fileBuffer.toString('utf8');
  assert.ok(csv.includes(alice.email) && csv.includes(alice.phone));
});

test('AC-COM-05-07 inspect and download hide foreign and malformed IDs', async () => {
  const f = fixture(['iam:manage_users']);
  const foreign = await f.create(undefined, undefined, 'shop-b');
  const hidden = (err: unknown) =>
    err instanceof CanonicalApiException &&
    err.getStatus() === 404 &&
    err.code === 'EXPORT_NOT_FOUND';
  for (const read of [f.inspect, f.download]) {
    await assert.rejects(read(foreign.data.id), hidden);
    const before = f.reads.jobs;
    await assert.rejects(read('abc'), hidden);
    assert.equal(f.reads.jobs, before, 'malformed IDs must not reach the UUID column');
  }
});

test('AC-COM-05-09 rejects download of pending and processing jobs without download audit', async () => {
  const f = fixture(['iam:manage_users']);
  const { data } = await f.create();
  for (const status of ['pending', 'processing']) {
    f.job()!.status = status;
    await assert.rejects(
      f.download(data.id),
      (err) =>
        err instanceof CanonicalApiException &&
        err.getStatus() === 409 &&
        err.code === 'EXPORT_NOT_READY'
    );
  }
  assert.equal(f.audits.length, 1);
});

test('AC-COM-05-08/12 download sends the checksummed CSV and records a masked tenant audit', async () => {
  const f = fixture(['iam:manage_users', 'pii:unmask']);
  const { data } = await f.create();
  f.job()!.filters = { ...f.job()!.filters, role: alice.email };
  const headers = new Map<string, string>();
  const controller = new ExportsController(f.service, {} as RbacService);
  const response = {
    setHeader: (key: string, value: string) => headers.set(key.toLowerCase(), String(value)),
    status(code: number) {
      assert.equal(code, 200);
      return this;
    },
    send(body: Buffer) {
      assert.equal(headers.get('content-length'), String(body.length));
      assert.equal(
        headers.get('x-export-checksum'),
        createHash('sha256').update(body).digest('hex')
      );
    },
  };
  await controller.downloadExport(
    data.id,
    { actorContext: f.actor } as unknown as Request,
    response as unknown as Response
  );
  assert.equal(headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(headers.get('content-disposition'), 'attachment; filename="' + data.file_name + '"');
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(
    f.audits.map((a) => [a.action, a.merchant_id, a.entity_id]),
    [
      ['EXPORT_REQUESTED', f.actor.merchantId, data.id],
      ['EXPORT_DOWNLOADED', f.actor.merchantId, data.id],
    ]
  );
  assert.equal(f.audits[1].new_value.filters.role, 'o***r@shopde.test');
});

test('FEAT-ADM-06 without DATA_EXPORT a new export is refused; an earlier one still downloads', async () => {
  const f = fixture(['iam:manage_users']);
  const { data } = await f.create();
  const audits = f.audits.length;
  capabilities.disable('DATA_EXPORT');
  try {
    await assert.rejects(
      f.create('another-key'),
      (e: unknown) =>
        e instanceof CanonicalApiException &&
        e.getStatus() === 403 &&
        e.code === 'CAPABILITY_DISABLED'
    );
    assert.equal(f.audits.length, audits, 'a refused export writes no job or audit');
    const { fileBuffer } = await f.download(data.id);
    assert.ok(fileBuffer.length > 0);
  } finally {
    capabilities.reset();
  }
});
