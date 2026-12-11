import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { getNavigation } from '../components/shell/navigation';
import { decodeList, decodeSummary, queuePaths } from '../features/claim-queue/queue';

test('queue navigation follows the tracking grant and preserves the existing case lookup', () => {
  const links = (...grants: string[]) =>
    getNavigation(grants)
      .filter((t) => t.group === 'Khiếu nại')
      .map((t) => t.href);
  assert.deepEqual(links(), []);
  assert.deepEqual(links('claim:verify_submit'), ['/?view=claims']);
  assert.deepEqual(links('shipment:track_exceptions'), ['/claims']);
  assert.deepEqual(links('shipment:track_exceptions', 'claim:verify_submit'), ['/claims']);
});

test('summary shares exact search, carrier, type and dates, independent of page, status and sort', () => {
  const urls = queuePaths(
    {
      q: ' YC+43 ',
      carrier: 'JT',
      type: 'DAMAGED',
      assignee_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      created_from: '2026-12-01',
      created_to: '2026-12-10',
      status: 'ACCEPTED',
      sort: 'carrier_deadline:asc',
    },
    2
  );
  const list = new URL(urls.list, 'https://test.invalid');
  const summary = new URL(urls.summary, list);
  assert.deepEqual(Object.fromEntries(summary.searchParams), {
    q: 'YC+43',
    carrier: 'JT',
    type: 'DAMAGED',
    assignee_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    created_from: '2026-12-01',
    created_to: '2026-12-10',
  });
  assert.deepEqual(Object.fromEntries(list.searchParams), {
    ...Object.fromEntries(summary.searchParams),
    status: 'ACCEPTED',
    sort: 'carrier_deadline:asc',
    page: '2',
  });
});

const counts = { DRAFT: 0, SUBMITTED: 2, IN_REVIEW: 0, ACCEPTED: 0, REJECTED: 0, CLOSED: 0 };
const envelope = (data: unknown) => ({ data, meta: { correlation_id: 'ref' } });

test('all six summary counts, including zero, must be real nonnegative integers', () => {
  const summary = (by_status: unknown) => decodeSummary(envelope({ total: 2, by_status }));
  assert.deepEqual(summary(counts)?.by_status, counts);
  assert.equal(summary({ ...counts, DRAFT: undefined }), null);
  assert.equal(summary({ ...counts, SUBMITTED: -1 }), null);
  assert.equal(summary({ ...counts, SUBMITTED: 1 }), null);
});

test('rejects malformed records rather than presenting bad money or a false empty result', () => {
  const item = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    status: 'ACCEPTED',
    tracking_code: 'VC-01',
    carrier_code: 'JT',
    claim_type: 'FEE',
    carrier_ticket: null,
    requested_amount: 40000,
    accepted_amount: 30000,
    assignee_display_name: null,
    evidence_count: 0,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-03T00:00:00Z',
    deadline_at: '2026-12-05T00:00:00Z',
  };
  const list = (items: unknown) =>
    decodeList(envelope({ page: 1, page_size: 25, total: 1, items }));
  assert.deepEqual(list([item])?.items, [item]);
  assert.equal(list([{ ...item, accepted_amount: 1.4 }]), null);
  assert.deepEqual(list([{ ...item, status: 'DRAFT', deadline_at: null }])?.items, [
    { ...item, status: 'DRAFT', deadline_at: null },
  ]);
  assert.equal(list([{ ...item, deadline_at: 'invalid' }]), null);
  assert.equal(list([{ ...item, id: '/outside' }]), null);
  assert.equal(list(null), null);
  assert.equal(list([]), null);
  assert.deepEqual(
    decodeList(envelope({ page: 2, page_size: 25, total: 1, items: [] }))?.items,
    []
  );
});
