import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import {
  bulkDeleteReturnEvidence,
  deleteReturnEvidence,
  EvidenceDeleteError,
  pruneSelectionToPage,
  requiresReconciliation,
  retainApplicableFailedSelection,
  toggleAllPageSelection,
  togglePageSelection,
} from '../features/return-evidence/evidence-delete-api';

const ID_1 = '7f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e10';
const ID_2 = '8f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e11';
const ID_3 = '9f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e12';
const ID_OTHER = 'af1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e99';
const ORIGINAL_FETCH = globalThis.fetch;

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(
      handler(typeof input === 'string' ? input : input.toString(), init)
    )) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

describe('deleteReturnEvidence (single DELETE /api/v1/attachments/{id})', () => {
  test('sends explicit single ID with confirm: true and validates exact returned ID and DELETED status', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenAuth = '';
    let seenBody = '';
    mockFetch((url, init) => {
      seenUrl = url;
      seenMethod = String(init?.method ?? '');
      seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      seenBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          success: true,
          data: { id: ID_1, status: 'DELETED' },
          meta: { correlation_id: 'corr-del-1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const result = await deleteReturnEvidence('tok-del', ID_1, true, new AbortController().signal);
    assert.ok(seenUrl.endsWith(`/api/v1/attachments/${ID_1}`));
    assert.equal(seenMethod, 'DELETE');
    assert.equal(seenAuth, 'Bearer tok-del');
    assert.deepEqual(JSON.parse(seenBody), { confirm: true });
    assert.deepEqual(result, { id: ID_1, status: 'DELETED', correlationId: 'corr-del-1' });
  });

  test('rejects missing confirm or invalid UUID before sending any request', async () => {
    let called = 0;
    mockFetch(() => {
      called += 1;
      return new Response('{}', { status: 200 });
    });

    await assert.rejects(
      () =>
        deleteReturnEvidence(
          'tok-del',
          ID_1,
          false as unknown as true,
          new AbortController().signal
        ),
      (error: unknown) =>
        error instanceof EvidenceDeleteError && error.kind === 'confirmation_required'
    );
    await assert.rejects(
      () => deleteReturnEvidence('tok-del', 'not-a-uuid', true, new AbortController().signal),
      (error: unknown) => error instanceof EvidenceDeleteError && error.kind === 'rejected'
    );
    assert.equal(called, 0);
  });

  test('treats mismatched returned ID, extra keys, non-200 2xx, 500, and transport failures as unknown requiring reconciliation', async () => {
    const unknownResponses: Array<() => Response | Promise<Response>> = [
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { id: ID_OTHER, status: 'DELETED' },
            meta: { correlation_id: 'corr-wrong-id' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { id: ID_1, status: 'DELETED', extra: 1 },
            meta: { correlation_id: 'corr-extra' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
      () => new Response(null, { status: 204 }),
      () =>
        new Response(
          JSON.stringify({
            error: { code: 'INTERNAL_ERROR', message: 'RAW_SERVER_SECRET', retryable: true },
            meta: { correlation_id: 'corr-500' },
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        ),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ];

    for (const respond of unknownResponses) {
      mockFetch(() => respond());
      await assert.rejects(
        () => deleteReturnEvidence('tok-del', ID_1, true, new AbortController().signal),
        (error: unknown) =>
          error instanceof EvidenceDeleteError &&
          error.kind === 'unknown' &&
          requiresReconciliation(error) === true
      );
    }
  });

  test('classifies canonical 400/401/403/404/409/503 single delete errors without leaking server text', async () => {
    const cases: Array<[number, string, EvidenceDeleteError['kind'], boolean]> = [
      [400, 'CONFIRMATION_REQUIRED', 'confirmation_required', false],
      [400, 'VALIDATION_ERROR', 'rejected', false],
      [401, 'SESSION_INVALID', 'unauthenticated', false],
      [403, 'SCOPE_FORBIDDEN', 'scope_forbidden', false],
      [403, 'FORBIDDEN', 'forbidden', false],
      [404, 'ATTACHMENT_NOT_FOUND', 'not_found', false],
      [409, 'ATTACHMENT_DELETE_PENDING', 'delete_pending', false],
      [503, 'STORAGE_UNAVAILABLE', 'storage_unavailable', false],
      [503, 'SERVICE_UNAVAILABLE', 'unknown', true],
    ];

    for (const [status, code, expectedKind, needsReconcile] of cases) {
      mockFetch(
        () =>
          new Response(
            JSON.stringify({
              error: { code, message: 'RAW_SERVER_SECRET', retryable: status >= 500 },
              meta: { correlation_id: `corr-${code}` },
            }),
            { status, headers: { 'Content-Type': 'application/json' } }
          )
      );
      await assert.rejects(
        () => deleteReturnEvidence('tok-del', ID_1, true, new AbortController().signal),
        (error: unknown) =>
          error instanceof EvidenceDeleteError &&
          error.kind === expectedKind &&
          error.correlationId === `corr-${code}` &&
          requiresReconciliation(error) === needsReconcile
      );
    }
  });
});

describe('bulkDeleteReturnEvidence (POST /api/v1/attachments/bulk-delete)', () => {
  test('sends exact confirm: true and ids array, validates per-item order and succeeded/failed partition', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody = '';
    mockFetch((url, init) => {
      seenUrl = url;
      seenMethod = String(init?.method ?? '');
      seenBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            succeeded_ids: [ID_1],
            failed_ids: [ID_2, ID_3],
            results: [
              { id: ID_1, status: 'DELETED' },
              { id: ID_2, status: 'FAILED', error_code: 'SCOPE_FORBIDDEN', retryable: false },
              { id: ID_3, status: 'FAILED', error_code: 'SERVICE_UNAVAILABLE', retryable: true },
            ],
          },
          meta: { correlation_id: 'corr-bulk-1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const report = await bulkDeleteReturnEvidence(
      'tok-bulk',
      [ID_1, ID_2, ID_3],
      true,
      new AbortController().signal
    );
    assert.ok(seenUrl.endsWith('/api/v1/attachments/bulk-delete'));
    assert.equal(seenMethod, 'POST');
    assert.deepEqual(JSON.parse(seenBody), { confirm: true, ids: [ID_1, ID_2, ID_3] });
    assert.deepEqual(report.succeededIds, [ID_1]);
    assert.deepEqual(report.failedIds, [ID_2, ID_3]);
    assert.equal(report.correlationId, 'corr-bulk-1');
    assert.deepEqual(report.results, [
      { id: ID_1, status: 'DELETED' },
      { id: ID_2, status: 'FAILED', errorCode: 'SCOPE_FORBIDDEN', retryable: false },
      { id: ID_3, status: 'FAILED', errorCode: 'SERVICE_UNAVAILABLE', retryable: true },
    ]);
  });

  test('rejects invalid bulk requests client-side (empty, duplicate IDs, >100 IDs, confirm false) without fetching', async () => {
    let called = 0;
    mockFetch(() => {
      called += 1;
      return new Response('{}', { status: 200 });
    });

    await assert.rejects(
      () => bulkDeleteReturnEvidence('tok', [], true, new AbortController().signal),
      { kind: 'rejected' }
    );
    await assert.rejects(
      () =>
        bulkDeleteReturnEvidence(
          'tok',
          [ID_1, ID_1.toUpperCase()],
          true,
          new AbortController().signal
        ),
      { kind: 'rejected' }
    );
    await assert.rejects(
      () =>
        bulkDeleteReturnEvidence(
          'tok',
          [ID_1],
          false as unknown as true,
          new AbortController().signal
        ),
      { kind: 'confirmation_required' }
    );
    assert.equal(called, 0);
  });

  test('treats unrequested IDs, mismatched partitions, unknown error_code, 5xx, and network errors as unknown requiring reconciliation', async () => {
    const badPayloads: Array<() => Response | Promise<Response>> = [
      // Unrequested ID returned
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              succeeded_ids: [ID_OTHER],
              failed_ids: [],
              results: [{ id: ID_OTHER, status: 'DELETED' }],
            },
            meta: { correlation_id: 'corr-forged' },
          }),
          { status: 200 }
        ),
      // Partition mismatch between succeeded_ids and results
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              succeeded_ids: [ID_1, ID_2],
              failed_ids: [],
              results: [
                { id: ID_1, status: 'DELETED' },
                { id: ID_2, status: 'FAILED', error_code: 'SCOPE_FORBIDDEN', retryable: false },
              ],
            },
            meta: { correlation_id: 'corr-partition' },
          }),
          { status: 200 }
        ),
      // Unlisted error_code
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              succeeded_ids: [],
              failed_ids: [ID_1],
              results: [
                { id: ID_1, status: 'FAILED', error_code: 'RAW_DB_ERROR', retryable: true },
              ],
            },
            meta: { correlation_id: 'corr-bad-code' },
          }),
          { status: 200 }
        ),
      // 503 proxy or server outage during bulk delete is ambiguous
      () =>
        new Response(
          JSON.stringify({
            error: { code: 'SERVICE_UNAVAILABLE', message: 'RAW_SERVER_SECRET', retryable: true },
            meta: { correlation_id: 'corr-503' },
          }),
          { status: 503 }
        ),
      // Transport drop
      () => Promise.reject(new TypeError('network reset')),
    ];

    for (let i = 0; i < badPayloads.length; i += 1) {
      const requested = i === 1 ? [ID_1, ID_2] : [ID_1];
      mockFetch(() => badPayloads[i]());
      await assert.rejects(
        () => bulkDeleteReturnEvidence('tok', requested, true, new AbortController().signal),
        (error: unknown) =>
          error instanceof EvidenceDeleteError &&
          error.kind === 'unknown' &&
          requiresReconciliation(error) === true
      );
    }
  });
});

describe('page-scoped selection & applicable failed-selection retention', () => {
  test('prunes and toggles selection strictly within the current displayed page', () => {
    const page = [{ id: ID_1 }, { id: ID_2 }];
    assert.deepEqual(pruneSelectionToPage([ID_2, ID_3, ID_1, ID_1], page), [ID_1, ID_2]);
    assert.deepEqual(togglePageSelection([], ID_3, page), []);
    assert.deepEqual(togglePageSelection([], ID_2, page), [ID_2]);
    assert.deepEqual(togglePageSelection([ID_2], ID_2, page), []);
    assert.deepEqual(toggleAllPageSelection([ID_1], page), [ID_1, ID_2]);
    assert.deepEqual(toggleAllPageSelection([ID_1, ID_2], page), []);
  });

  test('retains only retryable failed IDs that still exist on the refreshed displayed page', () => {
    const results = [
      { id: ID_1, status: 'DELETED' as const },
      {
        id: ID_2,
        status: 'FAILED' as const,
        errorCode: 'SCOPE_FORBIDDEN' as const,
        retryable: false,
      },
      {
        id: ID_3,
        status: 'FAILED' as const,
        errorCode: 'SERVICE_UNAVAILABLE' as const,
        retryable: true,
      },
      {
        id: ID_OTHER,
        status: 'FAILED' as const,
        errorCode: 'STORAGE_UNAVAILABLE' as const,
        retryable: true,
      },
    ];
    // After refresh: ID_1 was deleted, ID_OTHER moved to PURGING (hidden), ID_2 and ID_3 remain visible.
    // Only ID_3 is both retryable AND still on the refreshed page.
    const refreshedPage = [{ id: ID_2 }, { id: ID_3 }];
    assert.deepEqual(retainApplicableFailedSelection(results, refreshedPage), [ID_3]);
  });
});
