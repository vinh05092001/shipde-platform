import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, test } from 'node:test';
import { EvidenceError, postReturnEvidence } from '../features/return-evidence/evidence-api';
import {
  createEvidenceCommand,
  EVIDENCE_FILE_ACCEPT,
  MAX_EVIDENCE_BYTES,
} from '../features/return-evidence/evidence-command';

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x49, 0x48, 0x44, 0x52, 0x2d, 0x6f, 0x6b,
]);

const JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9,
]);

function makeWebp(
  chunk = 'VP8L',
  payload: Uint8Array<ArrayBuffer> = Uint8Array.from([0x2f, 0, 0, 0, 0])
): Uint8Array<ArrayBuffer> {
  const header = new TextEncoder().encode(`WEBP${chunk}`);
  const rest = new Uint8Array(header.length + 4 + payload.length);
  rest.set(header, 0);
  rest.set(payload, header.length + 4);
  const out = new Uint8Array(8 + rest.length);
  out.set(new TextEncoder().encode('RIFF'), 0);
  new DataView(out.buffer).setUint32(4, rest.length, true);
  out.set(rest, 8);
  return out;
}

const WEBP_BYTES = makeWebp('VP8L');
const ATTACHMENT_ID = '7f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e10';
const ORIGINAL_FETCH = globalThis.fetch;

test('AC-COM-06-43 sends XLSX bytes only for statement evidence', async () => {
  const header = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
  const workbook = makeFile('BANG-KE.XLSX', header);
  const statement = await createEvidenceCommand(ATTACHMENT_ID, workbook, 'STATEMENT');
  assert.ok('command' in statement);
  const body = JSON.parse(statement.command.body);
  assert.equal(body.mime_type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.deepEqual(Buffer.from(body.content_base64, 'base64'), Buffer.from(header));
  for (const entity of ['RETURN', 'CLAIM', 'DISCREPANCY'] as const) {
    assert.deepEqual(await createEvidenceCommand(ATTACHMENT_ID, workbook, entity), {
      problem: 'unsupported_format',
    });
  }
  const wrongBytes = makeFile('bang-ke.xlsx', PNG_BYTES);
  assert.deepEqual(await createEvidenceCommand(ATTACHMENT_ID, wrongBytes, 'STATEMENT'), {
    problem: 'unsupported_format',
  });
});

function makeFile(
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
  type = 'application/octet-stream'
): File {
  return new File([bytes], name, { type });
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeUploadResponse(
  fileName: string,
  bytes: Uint8Array,
  mimeType: string,
  correlationId = 'corr-ok-1'
) {
  return new Response(
    JSON.stringify({
      success: true,
      data: {
        id: ATTACHMENT_ID,
        merchant_id: 'm-1',
        file_name: fileName,
        file_size: bytes.byteLength,
        mime_type: mimeType,
        checksum_sha256: sha256(bytes),
        storage_key: `merchants/m-1/attachments/${ATTACHMENT_ID}/${fileName}`,
        entity_type: 'RETURN',
        entity_id: 'GHN123456',
        branch_id: null,
        warehouse_id: 'w-1',
        uploaded_by: 'u-1',
        status: 'ACTIVE',
        retention_days: 90,
        expires_at: '2027-03-03T10:00:00.000Z',
        metadata: { scan_status: 'HEURISTIC_PASSED' },
        created_at: '2026-12-03T10:00:00.000Z',
        updated_at: '2026-12-03T10:00:00.000Z',
      },
      meta: { correlation_id: correlationId },
    }),
    { status: 201, headers: { 'content-type': 'application/json' } }
  );
}

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

describe('return-evidence upload formats (FEAT-COM-06 Slice B1b)', () => {
  test('accepts a PDF declaration and preserves exact bytes only on the return form', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4\n% receipt\n');
    const file = makeFile('BIEN-BAN.PDF', bytes, '');
    const result = await createEvidenceCommand('GHN123456', file);
    assert.ok('command' in result);
    assert.equal(result.command.mimeType, 'application/pdf');
    assert.equal(result.command.checksum, sha256(bytes));
    assert.equal(
      JSON.parse(result.command.body).content_base64,
      Buffer.from(bytes).toString('base64')
    );
    assert.deepEqual(await createEvidenceCommand(ATTACHMENT_ID, file, 'CLAIM'), {
      problem: 'unsupported_format',
    });
    assert.deepEqual(await createEvidenceCommand('GHN123456', makeFile('wrong.png', bytes)), {
      problem: 'unsupported_format',
    });
  });

  test('accepts PNG, JPEG (.jpg/.JPG/.jpeg) and WebP (VP8 /VP8L/VP8X) with canonical MIME and frozen body', async () => {
    const cases: Array<{ name: string; bytes: Uint8Array<ArrayBuffer>; expectedMime: string }> = [
      { name: 'hop-rach.png', bytes: PNG_BYTES, expectedMime: 'image/png' },
      { name: 'HOP-RACH.PNG', bytes: PNG_BYTES, expectedMime: 'image/png' },
      { name: 'hop-rach.jpg', bytes: JPEG_BYTES, expectedMime: 'image/jpeg' },
      { name: 'HOP-RACH.JPG', bytes: JPEG_BYTES, expectedMime: 'image/jpeg' },
      { name: 'hop-rach.JPEG', bytes: JPEG_BYTES, expectedMime: 'image/jpeg' },
      { name: 'hop-rach.webp', bytes: makeWebp('VP8 '), expectedMime: 'image/webp' },
      { name: 'hop-rach.WebP', bytes: makeWebp('VP8L'), expectedMime: 'image/webp' },
      { name: 'HOP-RACH.WEBP', bytes: makeWebp('VP8X'), expectedMime: 'image/webp' },
    ];

    const keys = new Set<string>();
    for (const item of cases) {
      const result = await createEvidenceCommand(
        '  GHN123456  ',
        makeFile(item.name, item.bytes, '')
      );
      assert.equal(
        'command' in result,
        true,
        `expected ${item.name} (${item.expectedMime}) to be accepted, got ${JSON.stringify(result)}`
      );
      if (!('command' in result)) continue;

      const { command } = result;
      assert.equal(Object.isFrozen(command), true);
      assert.equal(command.returnRef, 'GHN123456');
      assert.equal(command.fileName, item.name);
      assert.equal(command.mimeType, item.expectedMime);
      assert.equal(command.size, item.bytes.byteLength);
      assert.match(command.idempotencyKey, /^[0-9a-f]{32}$/);
      keys.add(command.idempotencyKey);

      const parsed = JSON.parse(command.body) as Record<string, unknown>;
      assert.equal(parsed.file_name, item.name);
      assert.equal(parsed.mime_type, item.expectedMime);
      assert.equal(parsed.entity_type, 'RETURN');
      assert.equal(parsed.entity_id, 'GHN123456');
      assert.equal(parsed.content_base64, Buffer.from(item.bytes).toString('base64'));
      assert.equal(parsed.checksum_sha256, sha256(item.bytes));
    }
    assert.equal(keys.size, cases.length);
  });

  test('rejects mismatched extensions, bad signatures, WebP RIFF/chunk errors, and unsupported formats', async () => {
    const webpWithTrailingByte = new Uint8Array(WEBP_BYTES.length + 1);
    webpWithTrailingByte.set(WEBP_BYTES, 0);
    webpWithTrailingByte[WEBP_BYTES.length] = 0;

    const webpTruncated = WEBP_BYTES.slice(0, WEBP_BYTES.length - 1);

    const webpShort = new Uint8Array(19);
    webpShort.set(new TextEncoder().encode('RIFF'), 0);
    new DataView(webpShort.buffer).setUint32(4, 11, true);
    webpShort.set(new TextEncoder().encode('WEBPVP8L'), 8);

    const rejections: Array<{ label: string; file: File }> = [
      { label: '.jpg with PNG bytes', file: makeFile('damage.jpg', PNG_BYTES, 'image/jpeg') },
      { label: '.jpeg with WebP bytes', file: makeFile('damage.jpeg', WEBP_BYTES, 'image/jpeg') },
      { label: '.png with JPEG bytes', file: makeFile('damage.png', JPEG_BYTES, 'image/png') },
      { label: '.webp with JPEG bytes', file: makeFile('damage.webp', JPEG_BYTES, 'image/webp') },
      {
        label: '.jpg truncated JPEG header',
        file: makeFile('damage.jpg', Uint8Array.from([0xff, 0xd8]), 'image/jpeg'),
      },
      {
        label: '.webp with trailing byte (RIFF length mismatch)',
        file: makeFile('damage.webp', webpWithTrailingByte, 'image/webp'),
      },
      {
        label: '.webp truncated (RIFF length mismatch)',
        file: makeFile('damage.webp', webpTruncated, 'image/webp'),
      },
      {
        label: '.webp shorter than 20 bytes',
        file: makeFile('damage.webp', webpShort, 'image/webp'),
      },
      {
        label: '.webp with VP9 first chunk',
        file: makeFile('damage.webp', makeWebp('VP9 '), 'image/webp'),
      },
      { label: '.pdf refused', file: makeFile('proof.pdf', JPEG_BYTES, 'application/pdf') },
      { label: '.gif refused', file: makeFile('anim.gif', JPEG_BYTES, 'image/gif') },
      { label: 'extensionless filename', file: makeFile('damage', JPEG_BYTES, 'image/jpeg') },
      {
        label: 'dot only in path segment',
        file: makeFile('dir.png/damage', PNG_BYTES, 'image/png'),
      },
    ];

    for (const item of rejections) {
      const result = await createEvidenceCommand('GHN123456', item.file);
      assert.equal('problem' in result, true, `expected rejection for ${item.label}, got command`);
      if ('problem' in result) {
        assert.equal(result.problem, 'unsupported_format', item.label);
      }
    }
    assert.equal(EVIDENCE_FILE_ACCEPT, 'image/png,.png,image/jpeg,.jpg,.jpeg,image/webp,.webp');
  });

  test('enforces empty and 10 MB size checks on JPEG and WebP before reading content', async () => {
    const emptyJpg = await createEvidenceCommand(
      'GHN123456',
      makeFile('empty.jpg', new Uint8Array())
    );
    assert.deepEqual(emptyJpg, { problem: 'file_empty' });

    const emptyWebp = await createEvidenceCommand(
      'GHN123456',
      makeFile('empty.webp', new Uint8Array())
    );
    assert.deepEqual(emptyWebp, { problem: 'file_empty' });

    let readCalled = false;
    const hugeJpg = {
      name: 'huge.jpg',
      size: MAX_EVIDENCE_BYTES + 1,
      arrayBuffer: async () => {
        readCalled = true;
        return new ArrayBuffer(0);
      },
    } as unknown as File;
    const tooLarge = await createEvidenceCommand('GHN123456', hugeJpg);
    assert.deepEqual(tooLarge, { problem: 'too_large' });
    assert.equal(readCalled, false);
  });

  test('postReturnEvidence binds 201 response mime_type to the exact command MIME and treats mismatch as uncertain', async () => {
    const jpegResult = await createEvidenceCommand('GHN123456', makeFile('damage.JPG', JPEG_BYTES));
    assert.equal('command' in jpegResult, true);
    if (!('command' in jpegResult)) return;

    const webpResult = await createEvidenceCommand(
      'GHN123456',
      makeFile('damage.webp', WEBP_BYTES)
    );
    assert.equal('command' in webpResult, true);
    if (!('command' in webpResult)) return;

    const pngResult = await createEvidenceCommand('GHN123456', makeFile('damage.png', PNG_BYTES));
    assert.equal('command' in pngResult, true);
    if (!('command' in pngResult)) return;

    // Matching JPEG 201 succeeds
    globalThis.fetch = (() =>
      Promise.resolve(
        makeUploadResponse('damage.JPG', JPEG_BYTES, 'image/jpeg', 'corr-jpg-ok')
      )) as typeof fetch;
    const doneJpg = await postReturnEvidence(
      'tok-1',
      jpegResult.command,
      new AbortController().signal,
      () => undefined
    );
    assert.equal(doneJpg.attachmentId, ATTACHMENT_ID);
    assert.equal(doneJpg.mimeType, 'image/jpeg');
    assert.equal(doneJpg.correlationId, 'corr-jpg-ok');

    // Matching WebP 201 succeeds
    globalThis.fetch = (() =>
      Promise.resolve(
        makeUploadResponse('damage.webp', WEBP_BYTES, 'image/webp', 'corr-webp-ok')
      )) as typeof fetch;
    const doneWebp = await postReturnEvidence(
      'tok-1',
      webpResult.command,
      new AbortController().signal,
      () => undefined
    );
    assert.equal(doneWebp.attachmentId, ATTACHMENT_ID);
    assert.equal(doneWebp.mimeType, 'image/webp');
    assert.equal(doneWebp.correlationId, 'corr-webp-ok');

    // Mismatched response MIME -> unavailable (uncertain)
    const mismatchCases = [
      {
        label: 'JPEG command with PNG response',
        command: jpegResult.command,
        response: makeUploadResponse('damage.JPG', JPEG_BYTES, 'image/png', 'corr-mis-1'),
        expectedCorr: 'corr-mis-1',
      },
      {
        label: 'WebP command with JPEG response',
        command: webpResult.command,
        response: makeUploadResponse('damage.webp', WEBP_BYTES, 'image/jpeg', 'corr-mis-2'),
        expectedCorr: 'corr-mis-2',
      },
      {
        label: 'WebP command with non-canonical uppercase MIME',
        command: webpResult.command,
        response: makeUploadResponse('damage.webp', WEBP_BYTES, 'IMAGE/WEBP', 'corr-mis-3'),
        expectedCorr: 'corr-mis-3',
      },
      {
        label: 'PNG command with JPEG response',
        command: pngResult.command,
        response: makeUploadResponse('damage.png', PNG_BYTES, 'image/jpeg', 'corr-mis-4'),
        expectedCorr: 'corr-mis-4',
      },
    ];

    for (const item of mismatchCases) {
      globalThis.fetch = (() => Promise.resolve(item.response)) as typeof fetch;
      await assert.rejects(
        () =>
          postReturnEvidence('tok-1', item.command, new AbortController().signal, () => undefined),
        (err: unknown) => {
          assert.equal(err instanceof EvidenceError, true, item.label);
          const evErr = err as EvidenceError;
          assert.equal(evErr.kind, 'unavailable', item.label);
          assert.equal(evErr.correlationId, item.expectedCorr, item.label);
          return true;
        }
      );
    }
  });
});
