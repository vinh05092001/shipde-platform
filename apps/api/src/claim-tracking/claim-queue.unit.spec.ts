import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queueQuery } from './claim-queue-input';

test('exact search is trimmed and paging uses the queue defaults', () => {
  const q = queueQuery({ q: '  TKT_01  ' }, 'list');
  assert.equal(q.q, 'TKT_01');
  assert.deepEqual([q.page, q.page_size, q.sort], [1, 25, 'updated_at:desc']);
});

test('invalid filters and summary-only exclusions fail closed', () => {
  for (const bad of [
    { status: 'PAID' },
    { type: 'OTHER' },
    { carrier: 'VTP' },
    { q: ' ' },
    { q: ['A', 'B'] },
    { assignee_id: 'bad' },
    { created_to: '2026-02-30' },
    { created_from: '2026-03-01', created_to: '2026-02-28' },
    { page: '0' },
    { page_size: '101' },
    { sort: 'status:asc' },
    { merchant_id: 'ignored' },
  ])
    assert.throws(() => queueQuery(bad, 'list'), { code: 'VALIDATION_ERROR' });
  for (const key of ['status', 'page', 'page_size', 'sort'])
    assert.throws(() => queueQuery({ [key]: '1' }, 'summary'), { code: 'VALIDATION_ERROR' });
});
