import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShellTargets } from '@/components/shell/AppShell';
import { getNavigation } from '@/components/shell/navigation';
import { listSourceOrders } from '@/features/orders/source-order/api';
import { SourceOrderList, filterErrors } from '@/features/orders/source-order/SourceOrderList';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('SCR-ORD-01: the list reads GET /api/v1/orders with paging and only the filters set', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({
        data: [],
        meta: { correlation_id: 'c-1', page: 2, page_size: 20, has_more: false },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;
  const body = await listSourceOrders(
    { source_order_code: ' SO-1 ', recipient_name: '', created_from: '2026-12-01' },
    2,
    20
  );
  assert.equal(body.meta.page, 2);
  const url = new URL(calls[0]);
  assert.equal(url.pathname, '/api/v1/orders');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    page: '2',
    page_size: '20',
    source_order_code: 'SO-1',
    created_from: '2026-12-01',
  });
});

test('SCR-ORD-01: a refused list keeps its status for the forbidden state', async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'x' } }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  await assert.rejects(listSourceOrders({}, 1, 20), { status: 403, code: 'FORBIDDEN' });
});

test('SCR-ORD-01: filters mirror the API rules before any request', () => {
  assert.deepEqual(filterErrors({}), {});
  assert.deepEqual(filterErrors({ recipient_name: 'An', created_from: '2026-12-01' }), {});
  assert.ok(filterErrors({ recipient_name: 'A' }).recipient_name);
  assert.ok(filterErrors({ recipient_name: 'An_1' }).recipient_name);
  assert.ok(filterErrors({ source_order_code: 'x'.repeat(129) }).source_order_code);
  assert.equal(
    filterErrors({ created_from: '2026-12-09', created_to: '2026-12-01' }).created_to,
    'Ngày kết thúc phải từ ngày bắt đầu trở đi.'
  );
});

test('SCR-ORD-01: the first frame is a loading state with no sample rows', () => {
  const render = (grants: string[]) =>
    renderToStaticMarkup(
      <ShellTargets.Provider value={getNavigation(grants)}>
        <SourceOrderList />
      </ShellTargets.Provider>
    );
  const creator = render(['order:view', 'order:view_create']);
  assert.match(creator, /data-testid="source-order-list-loading"/);
  assert.match(creator, /href="\/orders\/new"/);
  assert.match(creator, /href="\/orders\/ingestions"/);
  assert.doesNotMatch(creator, /Dữ liệu mẫu|GHN88291042|minh họa/);
  const reader = render(['order:view']);
  assert.doesNotMatch(reader, /href="\/orders\/new"/);
});
