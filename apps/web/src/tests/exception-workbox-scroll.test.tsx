import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ExceptionWorkItem } from '@shipde/contracts';
import { decodeMe, decodeRoles } from '@/features/exceptions/access-contract';
import { decodeWorkbox } from '@/features/exceptions/exceptions-api';
import { ExceptionWorkboxTable } from '@/features/exceptions/ExceptionWorkbox';
import { NO_FILTERS } from '@/features/exceptions/useExceptionWorkbox';
import { ME_BODY, rolesBody } from './exception-access-fixtures';

const EVALUATED_AT = '2026-12-06T09:00:00.000Z';

const SYNTHETIC_ITEMS: ExceptionWorkItem[] = [
  {
    id: '20000000-0000-4000-8000-000000000001',
    shipment_id: '30000000-0000-4000-8000-000000000001',
    tracking_code: 'GHN882301944',
    carrier_code: 'GHN',
    shipment_status: 'OUT_FOR_DELIVERY',
    exception_type: 'DELIVERY_FAIL',
    status: 'OPEN',
    cod_amount: 1_450_000,
    assigned_to: null,
    warehouse_id: '40000000-0000-4000-8000-000000000001',
    branch_id: '50000000-0000-4000-8000-000000000001',
    priority_score: 92,
    deadline_at: '2026-12-06T07:30:00.000Z',
    due_state: 'OVERDUE',
    failed_attempts: 2,
    created_at: '2026-12-05T06:00:00.000Z',
  },
  {
    id: '20000000-0000-4000-8000-000000000002',
    shipment_id: '30000000-0000-4000-8000-000000000002',
    tracking_code: 'VTP994102318',
    carrier_code: 'VIETTEL_POST',
    shipment_status: 'IN_TRANSIT',
    exception_type: 'STUCK_IN_TRANSIT',
    status: 'CONTACTING',
    cod_amount: 0,
    assigned_to: ME_BODY.data.id,
    warehouse_id: '40000000-0000-4000-8000-000000000001',
    branch_id: null,
    priority_score: 64,
    deadline_at: '2026-12-06T11:30:00.000Z',
    due_state: 'DUE_SOON',
    failed_attempts: 1,
    created_at: '2026-12-05T14:30:00.000Z',
  },
];

test('FEAT-EXC-02: synthetic /me, /roles and /exceptions fixtures pass strict OpenAPI decoders', () => {
  assert.ok(decodeMe(ME_BODY), 'ME_BODY must pass decodeMe');
  assert.ok(
    decodeRoles(rolesBody(['shipment:track_exceptions'])),
    'rolesBody must pass decodeRoles'
  );
  const decoded = decodeWorkbox(
    {
      data: SYNTHETIC_ITEMS,
      meta: {
        correlation_id: 'corr-exc02-fixture',
        page: 1,
        page_size: 50,
        evaluated_at: EVALUATED_AT,
      },
    },
    1,
    NO_FILTERS
  );
  assert.ok(decoded, 'synthetic workbox page must pass decodeWorkbox');
  assert.equal(decoded.items.length, 2);
});

test('FEAT-EXC-02: ExceptionWorkboxTable wraps the table in a named keyboard-focusable scroll region and preserves table semantics', () => {
  const html = renderToStaticMarkup(
    <ExceptionWorkboxTable items={SYNTHETIC_ITEMS} evaluatedAt={EVALUATED_AT} page={1} />
  );

  const region = html.match(/<div[^>]*data-testid="exception-table-scroll"[^>]*>/)?.[0] ?? '';
  assert.ok(
    region,
    'expected keyboard-scrollable region wrapper with data-testid="exception-table-scroll"'
  );
  assert.match(region, /role="region"/);
  assert.match(region, /aria-label="Bảng hộp việc ngoại lệ giao hàng"/);
  assert.match(region, /tabindex="0"/i);
  assert.match(region, /overflow-x-auto/);
  assert.match(region, /focus-visible:outline-2/);
  assert.match(region, /focus-visible:outline-offset-2/);
  assert.match(region, /focus-visible:outline-\(--border-focus\)/);
  assert.ok(
    html.indexOf('data-testid="exception-table-scroll"') <
      html.indexOf('data-testid="exception-table"'),
    'scroll region must wrap the exception table'
  );

  assert.match(html, /<table[^>]*data-testid="exception-table"[^>]*>/);
  assert.match(
    html,
    /<caption class="sr-only">Ngoại lệ giao hàng, hạn gần nhất trước, trang 1<\/caption>/
  );
  for (const heading of [
    'Mức gấp',
    'Mã vận đơn',
    'Loại',
    'Trạng thái',
    'Tuổi',
    'COD',
    'Giao thất bại',
    'Người xử lý',
  ]) {
    assert.match(html, new RegExp(`<th[^>]*scope="col"[^>]*>${heading}</th>`));
  }
  assert.match(html, /GHN882301944/);
  assert.match(html, /1\.450\.000 ₫/);
  assert.match(html, /VTP994102318/);
  assert.match(html, /0 ₫/);
});
