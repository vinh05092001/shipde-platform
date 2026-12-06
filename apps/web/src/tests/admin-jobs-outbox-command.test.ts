import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeOutboxCommandResponse,
  outboxCommandFailureOf,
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
