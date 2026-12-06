import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeExportHistory } from '../features/exports/export-history';

const row = {
  id: '9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6d',
  resource: 'users',
  format: 'csv',
  status: 'completed',
  created_at: '2026-12-06T08:00:00Z',
  succeeded_rows: 2,
  failed_rows: 1,
  download_url: '/api/v1/exports/9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6d/download',
  filters: { private_value: 'forbidden-field' },
};

test('history decodes only display data and the canonical download entitlement', () => {
  const page = decodeExportHistory({ data: { items: [row], next_cursor: 'opaque-cursor' } });
  assert.equal(page?.nextCursor, 'opaque-cursor');
  assert.deepEqual(page?.items[0], {
    id: row.id,
    resource: 'users',
    status: 'completed',
    createdAt: row.created_at,
    succeeded: 2,
    failed: 1,
    filename: undefined,
    downloadable: true,
  });
  assert.equal(
    decodeExportHistory({
      data: { items: [{ ...row, download_url: '/elsewhere' }], next_cursor: null },
    })?.items[0].downloadable,
    false
  );
});

test('invalid history pages fail as a unit so paging never skips an unreadable row', () => {
  const decode = (items: unknown[], next_cursor: unknown = null) =>
    decodeExportHistory({ data: { items, next_cursor } });
  assert.equal(decode([row, { ...row, succeeded_rows: -1 }]), null);
  assert.equal(decode([{ ...row, resource: 'unknown' }]), null);
  assert.equal(decode([{ ...row, created_at: 'tomorrow' }]), null);
  assert.equal(decode([{ ...row, status: 'pending' }])?.items[0].downloadable, false);
  assert.equal(decode([row], ''), null);
});
