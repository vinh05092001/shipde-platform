import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  OutboxCommandError,
  decodeOutboxCommandResponse,
  outboxCommandFailureOf,
  runOutboxCommand,
} from '../features/admin-jobs/outbox-command-api';

const EVENT_ID = '00000000-0000-4000-8000-000000000001';

describe('decodeOutboxCommandResponse (FEAT-ADM-02 Slice B2)', () => {
  it('decodes valid requeue and discard command responses', () => {
    const requeued = decodeOutboxCommandResponse(
      {
        data: {
          id: EVENT_ID,
          status: 'PENDING',
          attempts: 0,
          version: 8,
          scheduled_at: '2026-12-06T08:00:00.000Z',
        },
        meta: { correlation_id: 'corr-requeue-1' },
      },
      'requeue',
      EVENT_ID,
      7
    );
    assert.ok(requeued);
    assert.equal(requeued.data.status, 'PENDING');
    assert.equal(requeued.data.attempts, 0);
    assert.equal(requeued.data.version, 8);
    assert.equal(requeued.correlationId, 'corr-requeue-1');

    const discarded = decodeOutboxCommandResponse(
      {
        data: {
          id: EVENT_ID,
          status: 'DISCARDED',
          attempts: 3,
          version: 8,
          scheduled_at: '2026-12-06T08:00:00.000Z',
        },
        meta: { correlation_id: 'corr-discard-1' },
      },
      'discard',
      EVENT_ID,
      7
    );
    assert.ok(discarded);
    assert.equal(discarded.data.status, 'DISCARDED');
    assert.equal(discarded.data.attempts, 3);
  });

  it('rejects non-increasing version, mismatched status/id, or non-zero attempts on requeue', () => {
    assert.equal(
      decodeOutboxCommandResponse(
        {
          data: {
            id: EVENT_ID,
            status: 'PENDING',
            attempts: 0,
            version: 7,
            scheduled_at: '2026-12-06T08:00:00.000Z',
          },
          meta: { correlation_id: 'corr-1' },
        },
        'requeue',
        EVENT_ID,
        7
      ),
      null
    );
    assert.equal(
      decodeOutboxCommandResponse(
        {
          data: {
            id: EVENT_ID,
            status: 'PENDING',
            attempts: 1,
            version: 8,
            scheduled_at: '2026-12-06T08:00:00.000Z',
          },
          meta: { correlation_id: 'corr-1' },
        },
        'requeue',
        EVENT_ID,
        7
      ),
      null
    );
    assert.equal(
      decodeOutboxCommandResponse(
        {
          data: {
            id: EVENT_ID,
            status: 'DISCARDED',
            attempts: 0,
            version: 8,
            scheduled_at: '2026-12-06T08:00:00.000Z',
          },
          meta: { correlation_id: 'corr-1' },
        },
        'requeue',
        EVENT_ID,
        7
      ),
      null
    );
  });
});

describe('outboxCommandFailureOf (FEAT-ADM-02 Slice B2)', () => {
  it('maps HTTP statuses and 409 error codes to closed failure kinds', () => {
    assert.equal(outboxCommandFailureOf(401, null), 'session');
    assert.equal(outboxCommandFailureOf(403, null), 'forbidden');
    assert.equal(outboxCommandFailureOf(404, null), 'not_found');
    assert.equal(
      outboxCommandFailureOf(409, { error: { code: 'OUTBOX_EVENT_NOT_REQUEUEABLE' } }),
      'not_requeueable'
    );
    assert.equal(outboxCommandFailureOf(409, { error: { code: 'STALE_OUTBOX_EVENT' } }), 'stale');
    assert.equal(outboxCommandFailureOf(503, null), 'unavailable');
  });
});

describe('runOutboxCommand status-first denial and token binding (FEAT-ADM-02 B2/B3)', () => {
  async function withStubbedEnv(
    fetchImpl: typeof globalThis.fetch,
    stored: string | null,
    fn: () => Promise<void>
  ) {
    const prevFetch = globalThis.fetch;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;
    globalThis.fetch = fetchImpl;
    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (key: string) => (key === 'shipde_session_ref' ? stored : null),
    };
    try {
      await fn();
    } finally {
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
      if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
      else (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
  }

  it('decides 403 and 401 on the status line without reading the body and cancels the body stream', async () => {
    for (const [status, expectedKind] of [
      [403, 'forbidden'],
      [401, 'session'],
    ] as const) {
      let jsonCalled = false;
      let cancelCalled = false;
      const fakeRes = {
        status,
        ok: false,
        headers: new Headers({ 'x-correlation-id': `corr-hdr-${status}` }),
        body: {
          cancel: async () => {
            cancelCalled = true;
          },
        },
        json: async () => {
          jsonCalled = true;
          return { meta: { correlation_id: 'should-not-be-read' } };
        },
      } as unknown as Response;

      await withStubbedEnv(
        async () => fakeRes,
        'operator-token',
        async () => {
          await assert.rejects(
            () =>
              runOutboxCommand(
                'operator-token',
                EVENT_ID,
                7,
                'requeue',
                new AbortController().signal
              ),
            (err: unknown) => {
              assert.ok(err instanceof OutboxCommandError);
              assert.equal(err.kind, expectedKind);
              assert.equal(err.correlationId, `corr-hdr-${status}`);
              return true;
            }
          );
          assert.equal(jsonCalled, false, `status ${status} must not read response body`);
          assert.equal(cancelCalled, true, `status ${status} must cancel response body`);
        }
      );
    }
  });

  it('always authenticates with the explicit session token instead of a newer tab stored token', async () => {
    let sentAuth: string | null = null;
    const fakeRes = {
      status: 200,
      ok: true,
      headers: new Headers({ 'x-correlation-id': 'corr-ok-1' }),
      json: async () => ({
        data: {
          id: EVENT_ID,
          status: 'PENDING',
          attempts: 0,
          version: 8,
          scheduled_at: '2026-12-06T08:00:00.000Z',
        },
        meta: { correlation_id: 'corr-ok-1' },
      }),
    } as unknown as Response;

    await withStubbedEnv(
      async (_input, init) => {
        const headers = init?.headers as Record<string, string> | undefined;
        sentAuth = headers?.Authorization ?? null;
        return fakeRes;
      },
      'newer-tab-token',
      async () => {
        const result = await runOutboxCommand(
          'operator-token',
          EVENT_ID,
          7,
          'requeue',
          new AbortController().signal
        );
        assert.equal(result.data.version, 8);
        assert.equal(sentAuth, 'Bearer operator-token');
      }
    );
  });
});
