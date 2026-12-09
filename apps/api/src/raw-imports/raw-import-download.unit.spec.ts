import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { RawImportDownloadService } from './raw-import-download.service';
import {
  contentDisposition,
  integrityFailed,
  isMissingObject,
  reprDigest,
  verifyIntegrity,
} from './raw-import-integrity';
import { rewriteRawImportPath } from './raw-import-path-guard';
import { RawImportsExceptionFilter } from './raw-imports-exception.filter';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const SHOP = randomUUID();
const USER = randomUUID();
const ID = randomUUID();
const BYTES = Buffer.from('waybill,cod_vnd\nGHN1,150000\n');

function harness(
  opts: {
    permissions?: string[];
    object?: () => Promise<Buffer>;
    auditFails?: () => boolean;
    sourceType?: string;
  } = {}
) {
  const audits: any[] = [];
  const row = {
    id: ID,
    merchant_id: SHOP,
    source_type: opts.sourceType ?? 'CARRIER_STATEMENT',
    file_name: 'sao kê 1.csv',
    content_type: 'text/csv',
    size_bytes: BYTES.length,
    sha256: sha(BYTES),
    storage_path: `s3://bucket/raw-imports/${SHOP}/CARRIER_STATEMENT/${sha(BYTES)}.csv`,
    uploaded_by_user_id: USER,
    created_at: new Date(),
  };
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: { findUnique: async () => ({ status: 'active', merchant_id: SHOP }) },
    rawSourceFile: {
      findFirst: async ({ where }: any) =>
        where.id === ID && where.merchant_id === SHOP ? row : null,
    },
  };
  const prisma: any = {
    $transaction: async (fn: any, options: any) => {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return fn(tx);
    },
    auditLog: {
      create: async ({ data }: any) => {
        if (opts.auditFails?.()) throw new Error('connection terminated');
        audits.push(data);
      },
    },
  };
  const rbac: any = {
    getActorPermissions: async () => opts.permissions ?? ['reconciliation:import_settlement_bank'],
  };
  const storage: any = { getObject: opts.object ?? (async () => Buffer.from(BYTES)) };
  const service = new RawImportDownloadService(prisma, rbac, storage);
  const ctx = {
    actor: { userId: USER, merchantId: SHOP, sessionId: randomUUID(), role: 'ACCOUNTANT' } as any,
    correlationId: randomUUID(),
    clientIp: '203.0.113.9',
  };
  return { service, ctx, audits };
}

async function rejectsWith(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

test('AC-IMP-01-09 returns the exact bytes after a re-hash and audits the download', async () => {
  const { service, ctx, audits } = harness();
  const { row, bytes } = await service.download(ID, ctx);
  assert.deepEqual(bytes, BYTES);
  assert.equal(row.id, ID);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'RAW_IMPORT_DOWNLOADED');
  assert.equal(audits[0].merchant_id, SHOP);
  assert.deepEqual(audits[0].new_value, {
    source_type: 'CARRIER_STATEMENT',
    size_bytes: BYTES.length,
    sha256: sha(BYTES),
  });
  assert.doesNotMatch(JSON.stringify(audits[0]), /203\.0\.113\.9|sao/);
});

test('AC-IMP-01-10 a changed, truncated or missing object is refused and audited, never sent', async () => {
  const cases: [() => Promise<Buffer>, string][] = [
    [async () => Buffer.from('waybill,cod_vnd\nGHN1,999999\n'), 'CHECKSUM_MISMATCH'],
    [async () => BYTES.subarray(1), 'SIZE_MISMATCH'],
    [
      async () => Promise.reject(Object.assign(new Error('x'), { name: 'NoSuchKey' })),
      'OBJECT_MISSING',
    ],
  ];
  for (const [object, reason] of cases) {
    const { service, ctx, audits } = harness({ object });
    await rejectsWith(service.download(ID, ctx), 500, 'RAW_IMPORT_INTEGRITY_FAILED');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'RAW_IMPORT_INTEGRITY_FAILED');
    assert.equal(audits[0].new_value.reason, reason);
    assert.equal(audits[0].new_value.expected_sha256, sha(BYTES));
  }
  const outage = harness({ object: async () => Promise.reject(new Error('socket hang up')) });
  await rejectsWith(outage.service.download(ID, outage.ctx), 503, 'STORAGE_UNAVAILABLE');
  assert.equal(outage.audits.length, 0);
});

test('AC-IMP-01-10 storage faults other than a missing key are a retryable 503, never audited', async () => {
  const s3 = (name: string | undefined, status: number) =>
    Object.assign(new Error('s3'), name ? { name } : {}, { $metadata: { httpStatusCode: status } });
  for (const err of [
    s3('NoSuchBucket', 404),
    s3('AccessDenied', 403),
    s3(undefined, 404),
    s3('InternalError', 500),
  ]) {
    const { service, ctx, audits } = harness({ object: async () => Promise.reject(err) });
    await rejectsWith(service.download(ID, ctx), 503, 'STORAGE_UNAVAILABLE');
    assert.equal(audits.length, 0);
  }
});

test('AC-IMP-01-10 an integrity failure answers 500 only once its audit row is written', async () => {
  let down = true;
  const tampered = async () => Buffer.from('waybill,cod_vnd\nGHN1,999999\n');
  const { service, ctx, audits } = harness({ object: tampered, auditFails: () => down });
  await assert.rejects(service.download(ID, ctx), (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 503);
    assert.equal(err.code, 'SERVICE_UNAVAILABLE');
    assert.equal(err.retryable, true);
    return true;
  });
  assert.equal(audits.length, 0);
  down = false;
  await rejectsWith(service.download(ID, ctx), 500, 'RAW_IMPORT_INTEGRITY_FAILED');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'RAW_IMPORT_INTEGRITY_FAILED');
});

test('AC-IMP-01-09 no byte is returned when the download audit cannot be written: retryable 503', async () => {
  const { service, ctx, audits } = harness({ auditFails: () => true });
  await rejectsWith(service.download(ID, ctx), 503, 'SERVICE_UNAVAILABLE');
  assert.equal(audits.length, 0);
});

test('AC-IMP-01-11 permission before id; foreign, malformed and undecodable ids are one 404', async () => {
  const denied = harness({ permissions: ['order:view_create'] });
  await rejectsWith(denied.service.download('%%bad', denied.ctx), 403, 'FORBIDDEN');
  const { service, ctx, audits } = harness();
  for (const id of [randomUUID(), 'not-a-uuid', 'invalid']) {
    await rejectsWith(service.download(id, ctx), 404, 'RAW_IMPORT_NOT_FOUND');
  }
  assert.equal(audits.length, 0);
  assert.equal(
    rewriteRawImportPath('/api/v1/raw-imports/%FF/content?x=1'),
    '/api/v1/raw-imports/invalid/content?x=1'
  );
  assert.equal(rewriteRawImportPath('/api/v1/raw-imports/%FF'), '/api/v1/raw-imports/invalid');
  assert.equal(rewriteRawImportPath(`/api/v1/raw-imports/${ID}`), `/api/v1/raw-imports/${ID}`);
});

test('AC-IMP-01-12 helpers: integrity verdicts, attachment name, digest and filter envelope', async () => {
  assert.deepEqual(verifyIntegrity(BYTES, { sha256: sha(BYTES), size_bytes: BYTES.length }), {
    ok: true,
  });
  assert.equal(
    contentDisposition('sao kê "đối soát" 1.csv'),
    `attachment; filename="sao ke __oi soat_ 1.csv"; filename*=UTF-8''sao%20k%C3%AA%20%22%C4%91%E1%BB%91i%20so%C3%A1t%22%201.csv`
  );
  assert.equal(
    reprDigest(sha(Buffer.alloc(0))),
    'sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:'
  );
  assert.equal(isMissingObject({ $metadata: { httpStatusCode: 404 } }), false);
  assert.equal(
    isMissingObject({ name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } }),
    false
  );
  assert.equal(isMissingObject({ name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } }), true);
  assert.equal(isMissingObject(new Error('timeout')), false);

  let sent: any;
  const headers: Record<string, string> = {};
  const res: any = {
    status: (s: number) => ((res.s = s), res),
    setHeader: (k: string, v: string) => ((headers[k] = v), res),
    end: (body: string) => (sent = { s: res.s, j: JSON.parse(body) }),
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId: 'c-9' }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  const filter = new RawImportsExceptionFilter();
  filter.catch(new CanonicalApiException(401, 'SESSION_INVALID', 'Hết phiên'), host);
  assert.equal(sent.s, 401);
  assert.equal(sent.j.error.next_action, 'LOGIN');
  assert.equal(sent.j.meta.correlation_id, 'c-9');
  assert.equal(headers['Cache-Control'], 'private, no-store');
  const echo = new CanonicalApiException(400, 'VALIDATION_ERROR', 'Sai', false, undefined, [
    { field: 'x', code: 'BAD', message: 'm', value: '0912345678' } as any,
  ]);
  filter.catch(echo, host);
  assert.deepEqual(sent.j.error.fields, [{ field: 'x', code: 'BAD', message: 'm' }]);
  filter.catch(integrityFailed(), host);
  assert.equal(sent.s, 500);
  assert.equal(sent.j.error.code, 'RAW_IMPORT_INTEGRITY_FAILED');
  assert.equal(sent.j.error.retryable, false);
});

test('P1-3 a SOURCE_ORDER file downloads only with order:view + pii:unmask; otherwise 404, no audit', async () => {
  const importOnly = ['reconciliation:import_settlement_bank'];
  for (const permissions of [
    importOnly,
    [...importOnly, 'order:view'],
    [...importOnly, 'pii:unmask'],
  ]) {
    const { service, ctx, audits } = harness({ sourceType: 'SOURCE_ORDER', permissions });
    await rejectsWith(service.download(ID, ctx), 404, 'RAW_IMPORT_NOT_FOUND');
    assert.equal(audits.length, 0);
  }
  const { service, ctx, audits } = harness({
    sourceType: 'SOURCE_ORDER',
    permissions: [...importOnly, 'order:view', 'pii:unmask'],
  });
  assert.deepEqual((await service.download(ID, ctx)).bytes, BYTES);
  assert.equal(audits[0].action, 'RAW_IMPORT_DOWNLOADED');
});
