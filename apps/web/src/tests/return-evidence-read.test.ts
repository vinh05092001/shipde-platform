import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, test } from 'node:test';
import {
  buildAttachmentListUrl,
  downloadReturnEvidence,
  type EvidenceReadError,
  extractDownloadFileName,
  getReturnEvidenceMetadata,
  listReturnEvidence,
  quarantineReturnEvidence,
  sanitizeDownloadFileName,
  saveEvidenceBlob,
  type ReturnEvidenceItem,
} from '../features/return-evidence/evidence-read-api';

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x49, 0x48, 0x44, 0x52, 0x2d, 0x6f, 0x6b,
]);
const PNG_SHA = createHash('sha256').update(PNG_BYTES).digest('hex');
const ATTACHMENT_ID = '7f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e10';
const ORIGINAL_FETCH = globalThis.fetch;

function makeFormatted(over: Record<string, unknown> = {}) {
  return {
    id: ATTACHMENT_ID,
    merchant_id: 'm-1',
    file_name: 'hộp rách (1).png',
    file_size: PNG_BYTES.byteLength,
    mime_type: 'image/png',
    checksum_sha256: PNG_SHA,
    storage_key: 'merchants/m-1/attachments/7f1d0a52/secret-key.png',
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
    ...over,
  };
}

function makeItem(over: Partial<ReturnEvidenceItem> = {}): ReturnEvidenceItem {
  return {
    id: ATTACHMENT_ID,
    fileName: 'hop-rach.png',
    fileSize: PNG_BYTES.byteLength,
    mimeType: 'image/png',
    checksum: PNG_SHA,
    entityId: 'GHN123456',
    retentionDays: 90,
    expiresAt: '2027-03-03T10:00:00.000Z',
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    scanStatus: 'HEURISTIC_PASSED',
    clearance: 'cleared',
    ...over,
  };
}

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(
      handler(typeof input === 'string' ? input : input.toString(), init)
    )) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

test('AC-COM-06-47 distinguishes quarantined RETURN metadata from unknown clearance', async () => {
  mockFetch(() =>
    Response.json({
      success: true,
      data: makeFormatted({ metadata: { scan_status: 'QUARANTINED' } }),
      meta: { correlation_id: 'corr-quarantine' },
    })
  );
  const { item } = await getReturnEvidenceMetadata(
    'token',
    ATTACHMENT_ID,
    new AbortController().signal
  );
  assert.equal(item.clearance, 'quarantined');
});

test('quarantine requires the confirmed target and committed RETURN clearance before reporting success', async () => {
  for (const row of [
    makeFormatted(),
    makeFormatted({ entity_type: 'CLAIM', metadata: { scan_status: 'QUARANTINED' } }),
    makeFormatted({ entity_id: 'GHN654321', metadata: { scan_status: 'QUARANTINED' } }),
    makeFormatted({
      id: '8f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e11',
      metadata: { scan_status: 'QUARANTINED' },
    }),
  ]) {
    mockFetch(() =>
      Response.json({ success: true, data: row, meta: { correlation_id: 'corr-reply' } })
    );
    await assert.rejects(
      quarantineReturnEvidence('token', ATTACHMENT_ID, 'GHN123456', new AbortController().signal),
      { kind: 'unavailable' }
    );
  }
});

describe('return-evidence-read query & filename helpers', () => {
  test('builds explicit RETURN query with optional entity_id and pagination, never merchant_id', () => {
    const unfiltered = new URL(buildAttachmentListUrl({ page: 2, pageSize: 20 }));
    assert.equal(unfiltered.pathname, '/api/v1/attachments');
    assert.equal(unfiltered.searchParams.get('entity_type'), 'RETURN');
    assert.equal(unfiltered.searchParams.get('entity_id'), null);
    assert.equal(unfiltered.searchParams.get('merchant_id'), null);
    assert.equal(unfiltered.searchParams.get('page'), '2');
    assert.equal(unfiltered.searchParams.get('page_size'), '20');

    const filtered = new URL(
      buildAttachmentListUrl({ entityId: '  GHN123456  ', page: 1, pageSize: 10 })
    );
    assert.equal(filtered.searchParams.get('entity_type'), 'RETURN');
    assert.equal(filtered.searchParams.get('entity_id'), 'GHN123456');
    assert.equal(filtered.searchParams.get('page'), '1');
    assert.equal(filtered.searchParams.get('page_size'), '10');
  });

  test('extracts RFC 5987 UTF-8 filename and sanitizes traversal, control, and forbidden chars', () => {
    assert.equal(
      extractDownloadFileName(
        `attachment; filename="hop_rach.png"; filename*=UTF-8''h%E1%BB%99p%20r%C3%A1ch%20%281%29.png`,
        'fallback.png'
      ),
      'hộp rách (1).png'
    );

    assert.equal(
      extractDownloadFileName(
        'attachment; filename="../../evil\\secret:name?.png"',
        'fallback.png'
      ),
      'secret_name_.png'
    );

    assert.equal(sanitizeDownloadFileName('..\\..\\bad\r\nname*<>|.png'), 'bad name____.png');
    assert.equal(sanitizeDownloadFileName('...'), 'attachment');
    assert.equal(sanitizeDownloadFileName(''), 'attachment');
  });
});

describe('listReturnEvidence & getReturnEvidenceMetadata', () => {
  test('decodes valid AttachmentListResponse, strips storage_key, and flags uncleared rows', async () => {
    let seenAuth = '';
    let seenUrl = '';
    mockFetch((url, init) => {
      seenUrl = url;
      seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(
        JSON.stringify({
          success: true,
          data: [
            makeFormatted(),
            makeFormatted({
              id: '8f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e11',
              file_name: 'pending.webp',
              mime_type: 'image/webp',
              metadata: { scan_status: 'PENDING' },
            }),
          ],
          meta: { correlation_id: 'corr-list-1', total: 25, page: 1, page_size: 20 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const page = await listReturnEvidence(
      'tok-1',
      { entityId: 'GHN123456', page: 1, pageSize: 20 },
      new AbortController().signal
    );
    assert.equal(seenAuth, 'Bearer tok-1');
    assert.ok(seenUrl.includes('entity_type=RETURN'));
    assert.ok(seenUrl.includes('entity_id=GHN123456'));
    assert.equal(page.total, 25);
    assert.equal(page.correlationId, 'corr-list-1');
    assert.equal(page.items.length, 2);
    assert.equal(page.items[0].clearance, 'cleared');
    assert.equal(page.items[1].clearance, 'uncleared');
    assert.equal('storage_key' in (page.items[0] as unknown as Record<string, unknown>), false);
    assert.equal('merchant_id' in (page.items[0] as unknown as Record<string, unknown>), false);
  });

  test('rejects off-contract list or metadata responses instead of rendering fabricated data', async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: [makeFormatted({ extra_field: true })],
            meta: { correlation_id: 'corr-bad', total: 1, page: 1, page_size: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    await assert.rejects(
      () => listReturnEvidence('tok-1', { page: 1, pageSize: 20 }, new AbortController().signal),
      { kind: 'unavailable', correlationId: 'corr-bad' }
    );

    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: makeFormatted({ id: '9f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e99' }),
            meta: { correlation_id: 'corr-mismatch' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    await assert.rejects(
      () => getReturnEvidenceMetadata('tok-1', ATTACHMENT_ID, new AbortController().signal),
      { kind: 'unavailable', correlationId: 'corr-mismatch' }
    );
  });
});

describe('downloadReturnEvidence', () => {
  test('downloads verified binary bytes with Authorization header and sanitized RFC 5987 filename', async () => {
    let seenAuth = '';
    mockFetch((_url, init) => {
      seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(PNG_BYTES, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Disposition': `attachment; filename="hop_rach.png"; filename*=UTF-8''h%E1%BB%99p%20r%C3%A1ch.png`,
          'X-Checksum-Sha256': PNG_SHA,
          'x-correlation-id': 'corr-dl-ok',
        },
      });
    });

    const result = await downloadReturnEvidence('tok-dl', makeItem(), new AbortController().signal);
    assert.equal(seenAuth, 'Bearer tok-dl');
    assert.equal(result.fileName, 'hộp rách.png');
    assert.equal(result.size, PNG_BYTES.byteLength);
    assert.equal(result.correlationId, 'corr-dl-ok');
    assert.equal(result.blob.type, 'image/png');
  });

  test('never succeeds on HTTP 200 JSON error body, empty body, or SHA-256 mismatch', async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            error: { code: 'STORAGE_UNAVAILABLE', message: 'SECRET_SERVER_TEXT' },
            meta: { correlation_id: 'corr-json-200' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
    await assert.rejects(
      () => downloadReturnEvidence('tok-dl', makeItem(), new AbortController().signal),
      { kind: 'unexpected_json', correlationId: 'corr-json-200' }
    );

    mockFetch(
      () =>
        new Response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'x-correlation-id': 'corr-corrupt',
          },
        })
    );
    await assert.rejects(
      () => downloadReturnEvidence('tok-dl', makeItem(), new AbortController().signal),
      { kind: 'integrity_failed', correlationId: 'corr-corrupt' }
    );
  });

  test('explicitly classifies denied (403), uncleared (409), missing (404), integrity (500), storage (503), and 401', async () => {
    const cases: Array<[number, string, EvidenceReadError['kind']]> = [
      [403, 'SCOPE_FORBIDDEN', 'scope_forbidden'],
      [403, 'FORBIDDEN', 'forbidden'],
      [404, 'ATTACHMENT_NOT_FOUND', 'not_found'],
      [409, 'ATTACHMENT_NOT_CLEARED', 'not_cleared'],
      [500, 'ATTACHMENT_INTEGRITY_FAILED', 'integrity_failed'],
      [503, 'STORAGE_UNAVAILABLE', 'storage_unavailable'],
      [401, 'SESSION_INVALID', 'unauthenticated'],
    ];

    for (const [status, code, expectedKind] of cases) {
      mockFetch(
        () =>
          new Response(
            JSON.stringify({
              error: { code, message: 'SECRET_SERVER_TEXT', retryable: status === 503 },
              meta: { correlation_id: `corr-${code}` },
            }),
            { status, headers: { 'Content-Type': 'application/json' } }
          )
      );
      await assert.rejects(
        () => downloadReturnEvidence('tok-dl', makeItem(), new AbortController().signal),
        { kind: expectedKind, correlationId: `corr-${code}` }
      );
    }
  });

  test('saveEvidenceBlob creates and revokes the temporary object URL cleanly', () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let clickedDownload = '';
    let removed = false;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const origDoc = globalThis.document;
    try {
      URL.createObjectURL = (() => {
        createdUrls.push('blob:http://localhost/test-1');
        return 'blob:http://localhost/test-1';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = ((url: string) => {
        revokedUrls.push(url);
      }) as typeof URL.revokeObjectURL;
      const anchor = {
        href: '',
        download: '',
        rel: '',
        click() {
          clickedDownload = this.download;
        },
        remove() {
          removed = true;
        },
      };
      globalThis.document = {
        createElement: () => anchor,
        body: { appendChild: () => anchor },
      } as unknown as Document;

      const revokeNow = saveEvidenceBlob(new Blob([PNG_BYTES], { type: 'image/png' }), 'anh.png');
      assert.deepEqual(createdUrls, ['blob:http://localhost/test-1']);
      assert.equal(clickedDownload, 'anh.png');
      assert.equal(removed, true);
      revokeNow();
      assert.deepEqual(revokedUrls, ['blob:http://localhost/test-1']);
      revokeNow();
      assert.deepEqual(revokedUrls, ['blob:http://localhost/test-1']);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      globalThis.document = origDoc;
    }
  });
});
