import assert from 'node:assert/strict';
import { decodeOutboxPage, isDateTime } from '../features/admin-jobs/outbox-api';

// FEAT-ADM-02 B4: strict decode of the outbox page (pure, no browser).
const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function item(n: number, over: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    event_type: 'shipment.created',
    status: 'FAILED',
    attempts: 5,
    version: 7,
    has_error: true,
    correlation_id: null,
    created_at: '2026-12-02T03:00:00Z',
    scheduled_at: '2026-12-02T03:05:00Z',
    ...over,
  };
}

function body(data: unknown[], total: number, page = 1) {
  return {
    data,
    meta: {
      correlation_id: CORR,
      status: 'FAILED',
      page,
      page_size: 50,
      total,
      counts: { FAILED: total, PENDING: 0, PROCESSING: 0 },
    },
  };
}

const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => item(from + i));

// Baselines that must keep decoding.
assert.ok(decodeOutboxPage(body([item(1)], 1), 'FAILED', 1));
assert.ok(decodeOutboxPage(body([], 0), 'FAILED', 1), 'empty status');
assert.ok(decodeOutboxPage(body(many(1, 50), 120), 'FAILED', 1), 'full first page');
assert.ok(decodeOutboxPage(body(many(101, 20), 120, 3), 'FAILED', 3), 'short last page');
assert.ok(decodeOutboxPage(body([], 60, 3), 'FAILED', 3), 'page past the end');
for (const name of ['shipment.created', 'notification:email-v2', 'A_b.c-d:e']) {
  assert.ok(decodeOutboxPage(body([item(1, { event_type: name })], 1), 'FAILED', 1), name);
}
assert.ok(decodeOutboxPage(body([item(1, { event_type: null })], 1), 'FAILED', 1));

// D4: event_type is a plain name (the API's own pattern) or null; anything else is off-contract.
for (const name of ['recipient: Jane Doe', ' shipment', '.shipment', 'x'.repeat(129), 'a\nb']) {
  assert.equal(decodeOutboxPage(body([item(1, { event_type: name })], 1), 'FAILED', 1), null, name);
}

// D2: the page and the counts are one snapshot, so the row count must match total and page.
assert.equal(decodeOutboxPage(body([], 1), 'FAILED', 1), null, 'count 1 with an empty first page');
assert.equal(decodeOutboxPage(body([item(1)], 2), 'FAILED', 1), null, 'one row of two on page 1');
assert.equal(decodeOutboxPage(body(many(1, 49), 120), 'FAILED', 1), null, 'short middle page');
assert.equal(decodeOutboxPage(body(many(101, 19), 120, 3), 'FAILED', 3), null, 'short last page');
assert.equal(decodeOutboxPage(body([item(1)], 60, 3), 'FAILED', 3), null, 'rows past the end');

// RFC 3339 four-digit years, including years below 100 (Date.UTC maps 0-99 to 1900-1999).
for (const ok of ['0099-12-02T03:05:00Z', '0000-01-01T00:00:00Z', '0004-02-29T00:00:00Z']) {
  assert.ok(isDateTime(ok), ok);
  assert.ok(decodeOutboxPage(body([item(1, { scheduled_at: ok })], 1), 'FAILED', 1), ok);
}
for (const bad of ['0099-02-29T00:00:00Z', '2026-02-30T00:00:00Z', '2026-12-02T03:05:60Z']) {
  assert.equal(isDateTime(bad), false, bad);
}

console.log('admin-jobs-outbox-decode: all assertions passed');
