import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import { canonicalError, logCorrelation } from './admin-jobs-exception.filter';
import { outboxQuery, outboxView, type OutboxRow } from './outbox-view';

const MARKER = 'SECRET-0912345678-recipient';

function row(patch: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: '7d0f5c1e-2b4a-4c8e-9f3d-1a2b3c4d5e6f',
    event_type: 'notification.dispatch',
    status: 'FAILED',
    attempts: 3,
    version: 7n,
    last_error: `provider said ${MARKER}`,
    correlation_id: 'A1B2C3D4-E5F6-4A7B-8C9D-0E1F2A3B4C5D',
    created_at: new Date('2026-12-01T01:02:03.004Z'),
    scheduled_at: new Date('2026-12-01T02:00:00.000Z'),
    ...patch,
  };
}

test('AC-ADM-02-05 closed projection withholds error text, odd event types and non-UUID correlation', () => {
  const view = outboxView(row());
  assert.deepEqual(view, {
    id: '7d0f5c1e-2b4a-4c8e-9f3d-1a2b3c4d5e6f',
    event_type: 'notification.dispatch',
    status: 'FAILED',
    attempts: 3,
    version: 7,
    has_error: true,
    correlation_id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    created_at: '2026-12-01T01:02:03.004Z',
    scheduled_at: '2026-12-01T02:00:00.000Z',
  });
  const odd = outboxView(
    row({ event_type: `x ${MARKER}`, correlation_id: '0912345678', last_error: null })
  );
  assert.equal(odd.event_type, null);
  assert.equal(odd.correlation_id, null);
  assert.equal(odd.has_error, false);
  // D8: attempts is the stored count of the current round; the version is what a command matches.
  assert.deepEqual(
    [outboxView(row({ attempts: 1, version: 12n })).attempts, outboxView(row()).version],
    [1, 7]
  );
  // A version outside the safe integer range is a data fault: the request fails closed.
  assert.throws(() => outboxView(row({ version: 2n ** 53n })));
  assert.throws(() => outboxView(row({ version: -1n })));
  assert.ok(!JSON.stringify([view, odd]).includes(MARKER));
  assert.ok(!JSON.stringify([view, odd]).includes('0912345678'));
});

test('AC-ADM-02-04 query defaults, bounds and field-only validation errors', () => {
  assert.deepEqual(outboxQuery({}), { status: 'FAILED', page: 1, page_size: 50 });
  assert.deepEqual(outboxQuery({ status: 'PENDING', page: '100000', page_size: '200' }), {
    status: 'PENDING',
    page: 100000,
    page_size: 200,
  });
  const bad = [
    { status: 'PUBLISHED' },
    { status: ['FAILED', 'PENDING'] },
    { status: 'failed' },
    { page: '0' },
    { page: '100001' },
    { page: '1.5' },
    { page_size: '201' },
    { page_size: ['10'] },
  ];
  for (const raw of bad) {
    assert.throws(
      () => outboxQuery(raw),
      (err: unknown) => {
        assert.ok(err instanceof HttpException);
        assert.equal(err.getStatus(), 400);
        const body = JSON.stringify(err.getResponse());
        assert.ok(body.includes('VALIDATION_ERROR'));
        assert.ok(!body.includes('PUBLISHED') && !body.includes('100001'));
        return true;
      }
    );
  }
});

test('AC-ADM-02-06 error pass-through keeps typed fields and logs only UUID correlation', () => {
  const session = canonicalError(
    { error: { code: 'SESSION_INVALID', message: 'm', retryable: false } },
    401
  );
  assert.deepEqual(session, {
    code: 'SESSION_INVALID',
    message: 'm',
    retryable: false,
    next_action: 'LOGIN',
  });
  const plain = canonicalError(
    { error: { code: 'UNAUTHENTICATED', message: 'm', retryable: false, next_action: 7 } },
    401
  );
  assert.deepEqual(plain, { code: 'UNAUTHENTICATED', message: 'm', retryable: false });
  assert.equal(canonicalError({ error: { code: 'X', message: 'm' } }, 403), null);
  assert.equal(canonicalError({ message: 'Forbidden resource', statusCode: 403 }, 403), null);
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  assert.equal(logCorrelation(uuid), uuid);
  assert.match(logCorrelation('0912345678'), /^withheld:[0-9a-f-]{36}$/);
});
