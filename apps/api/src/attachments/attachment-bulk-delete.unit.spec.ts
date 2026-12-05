import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { AttachmentDeleteService, classifyBulkDeleteError } from './attachment-delete.service';
import {
  MAX_BULK_DELETE_IDS,
  readDeleteConfirmation,
  registerAttachmentDeleteParser,
  requireBulkDeleteRequest,
} from './delete-confirmation';

function runParser(
  raw: string | Buffer,
  contentType?: string,
  path = '/api/v1/attachments/bulk-delete'
) {
  const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
  const req = Readable.from(buf.length ? [buf] : []) as unknown as BankBodyRequest & {
    method: string;
    url: string;
  };
  req.method = 'POST';
  req.path = path;
  req.url = path;
  req.headers = {
    ...(contentType !== undefined ? { 'content-type': contentType } : {}),
    'content-length': String(buf.length),
  };
  let handler: ((r: BankBodyRequest, res: unknown, next: () => void) => void) | undefined;
  registerAttachmentDeleteParser({
    use: (fn: unknown) => {
      handler = fn as typeof handler;
    },
  } as Parameters<typeof registerAttachmentDeleteParser>[0]);
  assert.ok(handler);
  let called = false;
  handler(req, {}, () => {
    called = true;
  });
  assert.equal(called, true);
  return readDeleteConfirmation(req);
}

test('AC-21: bulk delete requires literal confirm:true, bounded unique string ids, and no extra fields', () => {
  const id = randomUUID();
  assert.deepEqual(requireBulkDeleteRequest({ confirm: true, ids: [id] }), [id]);
  assert.deepEqual(requireBulkDeleteRequest({ confirm: true, ids: ['invalid-id', id] }), [
    'invalid-id',
    id,
  ]);
  const maxIds = Array.from({ length: MAX_BULK_DELETE_IDS }, () => randomUUID());
  assert.equal(
    requireBulkDeleteRequest({ confirm: true, ids: maxIds }).length,
    MAX_BULK_DELETE_IDS
  );

  for (const value of [
    null,
    undefined,
    [],
    true,
    'true',
    1,
    {},
    { ids: [id] },
    { confirm: false, ids: [id] },
    { confirm: 'true', ids: [id] },
    { confirm: 1, ids: [id] },
    Object.create({ confirm: true, ids: [id] }),
  ]) {
    assert.throws(() => requireBulkDeleteRequest(value), { code: 'CONFIRMATION_REQUIRED' });
  }

  for (const field of ['merchant_id', 'entity_id', 'storage_key', 'force', 'actor']) {
    assert.throws(() => requireBulkDeleteRequest({ confirm: true, ids: [id], [field]: 'x' }), {
      code: 'VALIDATION_ERROR',
    });
  }

  const inheritedIds = Object.assign(Object.create({ ids: [id] }), { confirm: true });
  const sparse = new Array<string>(2);
  sparse[0] = id;
  for (const invalid of [
    { confirm: true },
    inheritedIds,
    { confirm: true, ids: id },
    { confirm: true, ids: [] },
    { confirm: true, ids: [...maxIds, randomUUID()] },
    { confirm: true, ids: [id, null] },
    { confirm: true, ids: [123] },
    { confirm: true, ids: [{}] },
    { confirm: true, ids: sparse },
    { confirm: true, ids: [id, id] },
    { confirm: true, ids: [id, id.toUpperCase()] },
    { confirm: true, ids: ['bad-id', 'bad-id'] },
  ]) {
    assert.throws(() => requireBulkDeleteRequest(invalid), { code: 'VALIDATION_ERROR' });
  }
});

test('AC-21: bulk delete raw JSON reader rejects duplicate keys, invalid JSON, bad media type and oversized payloads', async () => {
  const id = randomUUID();
  assert.deepEqual(
    await runParser(JSON.stringify({ confirm: true, ids: [id] }), 'application/json'),
    { confirm: true, ids: [id] }
  );
  assert.deepEqual(await runParser(''), {});

  for (const [raw, type] of [
    [`{"ids":["${id}"],"confirm":false,"confirm":true}`, 'application/json'],
    [`{"ids":["${id}"],"ids":["${randomUUID()}"],"confirm":true}`, 'application/json'],
    ['{', 'application/json'],
    [JSON.stringify({ confirm: true, ids: [id] }), 'text/plain'],
    [Buffer.from([0x7b, 0xff, 0x7d]), 'application/json'],
  ] as const) {
    await assert.rejects(() => runParser(raw, type), { code: 'VALIDATION_ERROR' });
  }

  await assert.rejects(
    () =>
      runParser(
        JSON.stringify({ confirm: true, ids: ['a'.repeat(17 * 1024)] }),
        'application/json'
      ),
    { code: 'PAYLOAD_TOO_LARGE' }
  );
});

test('AC-20/24: classifyBulkDeleteError maps only canonical safe codes and hides backend details', () => {
  const expected: Array<[string, boolean]> = [
    ['VALIDATION_ERROR', false],
    ['ATTACHMENT_NOT_FOUND', false],
    ['SCOPE_FORBIDDEN', false],
    ['FORBIDDEN', false],
    ['SESSION_INVALID', false],
    ['ATTACHMENT_DELETE_PENDING', true],
    ['STORAGE_UNAVAILABLE', true],
    ['SERVICE_UNAVAILABLE', true],
  ];
  for (const [code, retryable] of expected) {
    assert.deepEqual(
      classifyBulkDeleteError(
        new CanonicalApiException(400, code, 'secret backend detail', !retryable)
      ),
      { error_code: code, retryable, unexpected: false }
    );
  }
  for (const unknown of [
    new CanonicalApiException(500, 'UNMAPPED_SQL_ERROR', 'SELECT * FROM secrets'),
    new Error('S3 access denied for s3://prod-bucket/merchants/x/key.png'),
    'raw-string-error',
    null,
  ]) {
    assert.deepEqual(classifyBulkDeleteError(unknown), {
      error_code: 'INTERNAL_ERROR',
      retryable: true,
      unexpected: true,
    });
  }
});

test('AC-24: unexpected bulk item failure logs only error class name and never user input or backend message', async () => {
  const service = new AttachmentDeleteService(
    {} as ConstructorParameters<typeof AttachmentDeleteService>[0],
    {} as ConstructorParameters<typeof AttachmentDeleteService>[1],
    {} as ConstructorParameters<typeof AttachmentDeleteService>[2],
    { S3_BUCKET: 'private-bucket' }
  );
  const sensitiveInputId = 'user-input-phone-0901234567';
  const sensitiveCorrelation = 'client-email@example.com';
  service.remove = async () => {
    throw new TypeError(
      'secret-db-message s3://private-bucket/merchants/m/attachments/a/secret.png'
    );
  };

  const originalError = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    const report = await service.bulkRemove(
      { userId: randomUUID(), merchantId: randomUUID(), role: 'OWNER' },
      { confirm: true, ids: [sensitiveInputId] },
      '127.0.0.1',
      sensitiveCorrelation,
      { authorized: true }
    );
    assert.deepEqual(report, {
      succeeded_ids: [],
      failed_ids: [sensitiveInputId],
      results: [
        {
          id: sensitiveInputId,
          status: 'FAILED',
          error_code: 'INTERNAL_ERROR',
          retryable: true,
        },
      ],
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(lines.length, 1);
  assert.match(lines[0], /"error":"TypeError"/);
  assert.match(lines[0], /"correlationId":"withheld:/);
  assert.ok(!lines[0].includes('secret-db-message'));
  assert.ok(!lines[0].includes('private-bucket'));
  assert.ok(!lines[0].includes(sensitiveInputId));
  assert.ok(!lines[0].includes(sensitiveCorrelation));
});
