import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PickupRequest, ShipmentListItem } from '@shipde/contracts';
import type { RoleDashboardPayload } from '@/features/role-dashboard/api';
import type { CodMismatch } from '@/features/role-dashboard/extras-api';
import { RoleDashboardBody } from '@/features/role-dashboard/RoleDashboardPanel';
import { buildTodos, chartDays, maskRecipient } from '@/features/role-dashboard/todo';
import type { DashboardExtras } from '@/features/role-dashboard/useDashboardExtras';

const PAYLOAD: RoleDashboardPayload = {
  data: {
    business_date: '2026-12-10',
    time_zone: 'Asia/Ho_Chi_Minh',
    scope: 'SHOP',
    orders: {
      created_today: 14,
      created_last_7_days: 120,
      created_by_day: [18, 20, 15, 22, 13, 18, 14],
    },
    exceptions: { open: 6, overdue: 2, due_soon: 1, opened_today: 3 },
    returns: { expected: 4, received_today: 1 },
  },
  correlationId: 'corr-1',
  evaluatedAt: '2026-12-10T05:30:00.000Z',
};

const pickup = (id: string, start: string, end: string, parcels: number): PickupRequest => ({
  id,
  status: 'REQUESTED',
  carrier_account_id: '00000000-0000-4000-8000-000000000001',
  carrier_code: 'GHN',
  warehouse_id: '00000000-0000-4000-8000-000000000002',
  pickup_date: '2026-12-10',
  shift: 'AFTERNOON',
  window_start: start,
  window_end: end,
  shipment_ids: Array.from(
    { length: parcels },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  ),
  created_by: '00000000-0000-4000-8000-000000000003',
  created_at: '2026-12-09T03:00:00.000Z',
  cancelled_at: null,
  cancelled_by: null,
});

const COD: CodMismatch = {
  from: '2026-11-11',
  to: '2026-12-10',
  short: 2,
  over: 1,
  multiple: 0,
  differenceVnd: -1_240_000,
};

const shipment = (n: number): ShipmentListItem => ({
  id: `00000000-0000-4000-8000-00000000010${n}`,
  tracking_code: `GHN882341${n}VN`,
  carrier_code: n % 2 ? 'GHN' : 'VIETTEL_POST',
  status: n % 2 ? 'IN_TRANSIT' : 'DELIVERED',
  order_code: `DH-${n}`,
  recipient_name: 'Nguyễn Thị Hoa',
  cod_amount: 450_000,
  warehouse_id: null,
  created_at: '2026-12-10T03:42:00.000Z',
});

test('D23: to-do items come only from real figures and sort by urgency', () => {
  const items = buildTodos({
    data: PAYLOAD.data,
    pickups: {
      items: [pickup('p1', '2026-12-10T06:00:00.000Z', '2026-12-10T10:00:00.000Z', 12)],
      more: false,
    },
    cod: COD,
  });
  assert.deepEqual(
    items.map((i) => [i.key, i.tone, i.count]),
    [
      ['overdue', 'risk', '2'],
      ['due-soon', 'warn', '1'],
      ['pickups', 'warn', '1'],
      ['cod', 'warn', '3'],
      ['returns', 'info', '4'],
    ]
  );
  const byKey = Object.fromEntries(items.map((i) => [i.key, i]));
  assert.equal(byKey.overdue.href, '/exceptions?due_state=OVERDUE');
  assert.equal(byKey.pickups.detail, 'Sớm nhất 13:00–17:00 · 12 vận đơn');
  assert.equal(byKey.cod.detail, '2 thiếu · 1 thừa · 11/11–10/12');
  assert.match(byKey.cod.hint ?? '', /-1\.240\.000 ₫/);
  // Zero, missing or unpermitted sources add nothing
  const none = buildTodos({
    data: { ...PAYLOAD.data, exceptions: null, returns: { expected: 0, received_today: 0 } },
    pickups: { items: [], more: false },
    cod: { ...COD, short: 0, over: 0 },
  });
  assert.deepEqual(none, []);
  // A huge figure keeps the count tile narrow; the exact figure stays in the tooltip
  const [big] = buildTodos({
    data: { ...PAYLOAD.data, exceptions: null, returns: { expected: 123_456, received_today: 0 } },
    pickups: null,
    cod: null,
  });
  assert.equal(big.count, '9.999+');
  assert.equal(big.countFull, '123.456');
});

test('D24: the chart days end with business_date and use Vietnamese weekdays and dd/MM', () => {
  const days = chartDays('2026-12-10', [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(
    days.map((d) => [d.label, d.dayMonth, d.count, d.today]),
    [
      ['T6', '04/12', 1, false],
      ['T7', '05/12', 2, false],
      ['CN', '06/12', 3, false],
      ['T2', '07/12', 4, false],
      ['T3', '08/12', 5, false],
      ['T4', '09/12', 6, false],
      ['Hôm nay', '10/12', 7, true],
    ]
  );
});

test('D22: recipients are shown as initials; already masked names stay as the API sent them', () => {
  assert.equal(maskRecipient('Nguyễn Thị Hoa'), 'N*** T*** H***');
  assert.equal(maskRecipient('N*** T*** H***'), 'N*** T*** H***');
  assert.equal(maskRecipient('  '), '—');
});

test('D22–D24: the overview renders the to-do card, the 7-day chart and the newest shipments', () => {
  const extras: DashboardExtras = {
    shipments: { phase: 'ready', value: [1, 2, 3, 4, 5].map(shipment) },
    pickups: { phase: 'ready', value: { items: [], more: false } },
    cod: { phase: 'ready', value: COD },
  };
  const html = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'ready', dashboard: PAYLOAD }}
      onReload={() => {}}
      permissions={['order:view', 'order:view_create']}
      extras={extras}
    />
  );
  assert.match(html, /Việc cần làm ngay/);
  const todo = [...html.matchAll(/data-testid="role-dashboard-todo-([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(todo, ['overdue', 'due-soon', 'cod', 'returns']);
  assert.match(html, /data-testid="role-dashboard-chart-total"[^>]*>Tổng 120</);
  assert.match(html, /data-testid="role-dashboard-bar-2026-12-10" data-today="true"/);
  assert.match(html, /<caption>Số đơn tạo mỗi ngày trong 7 ngày qua<\/caption>/);
  assert.equal(html.match(/data-testid="role-dashboard-shipment-/g)?.length, 5);
  assert.match(html, /N\*\*\* T\*\*\* H\*\*\*/);
  assert.doesNotMatch(html, /Nguyễn Thị Hoa/);
  assert.match(html, /450\.000 ₫/);
  assert.match(html, />10:42 10\/12</);
  assert.match(html, /href="\/shipments"[^>]*>Xem tất cả/);
  // One primary call to action
  assert.equal(html.match(/btn-primary/g)?.length, 1);
});

test('D22: unpermitted reads leave no card and no error; a failed read offers a retry', () => {
  const off = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'ready', dashboard: PAYLOAD }} onReload={() => {}} />
  );
  assert.doesNotMatch(off, /role-dashboard-shipments|Chưa tải được|403/);
  const failed = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'ready', dashboard: PAYLOAD }}
      onReload={() => {}}
      extras={{
        shipments: { phase: 'failed' },
        pickups: { phase: 'failed' },
        cod: { phase: 'off' },
      }}
    />
  );
  assert.match(failed, /Chưa tải được vận đơn mới nhất/);
  assert.match(failed, /data-testid="role-dashboard-todo-failed"[^>]*>Chưa tải được lịch lấy hàng/);
});
