import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { type WorkboxFilters, decodeWorkbox } from '@/features/exceptions/exceptions-api';
import { activeChips, clearFilters, removeChip } from '@/features/exceptions/filter-chips';
import {
  UNASSIGNED,
  isFiltered,
  parseWaybillSearch,
  readWorkboxQuery,
  summaryParams,
  workboxParams,
  writeWorkboxSearch,
} from '@/features/exceptions/filter-query';
import { formatDueIn, formatDueShort } from '@/features/exceptions/labels';
import { decodeAssignees } from '@/features/exceptions/people-api';
import { actionsFor } from '@/features/exceptions/WorkboxRow';
import { activeGroup, withGroup } from '@/features/exceptions/StatusTabs';
import { decodeSummary } from '@/features/exceptions/summary-api';
import { SUMMARY_CARDS } from '@/features/exceptions/SummaryCards';
import { ME_BODY } from './exception-access-fixtures';

// FEAT-EXC-02 Slice B4: the redesigned workbox's URL state, tabs, chips, cards and decoders.
const NONE: WorkboxFilters = { type: '', status: '' };
const SELF = ME_BODY.data.id;
const WH = '40000000-0000-4000-8000-000000000001';

const item = (over: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  shipment_id: '22222222-2222-4222-8222-222222222222',
  tracking_code: 'GHN123456',
  carrier_code: 'GHN',
  shipment_status: 'IN_TRANSIT',
  exception_type: 'DELIVERY_FAIL',
  status: 'OPEN',
  cod_amount: 100000,
  assigned_to: null,
  warehouse_id: null,
  branch_id: null,
  priority_score: 0,
  deadline_at: '2026-12-03T10:00:00Z',
  due_state: 'DUE_SOON',
  failed_attempts: 2,
  created_at: '2026-12-01T08:00:00Z',
  ...over,
});
const page = (items: unknown[]) => ({
  data: items,
  meta: { correlation_id: 'c', page: 1, page_size: 50, evaluated_at: '2026-12-03T09:00:00Z' },
});
const summary = (over: Record<string, unknown> = {}) => ({
  data: {
    status_groups: { NEEDS_ACTION: 7, WAITING_REATTEMPT: 1, RESCUED: 1, RETURNS: 2, ALL: 9 },
    due_states: { OVERDUE: 1, DUE_SOON: 3, ON_TRACK: 3 },
    unassigned: 7,
    open_cod_total: 1_140_000,
    ...over,
  },
  meta: { correlation_id: 'corr-summary', evaluated_at: '2026-12-10T09:00:00Z' },
});

test('AC-EXC-02-19: the waybill search is normalised like the API and refused when it would 400', () => {
  assert.equal(parseWaybillSearch(''), null);
  assert.equal(parseWaybillSearch('   '), null);
  assert.equal(parseWaybillSearch(' ghn 12 ab.c-9 '), 'GHN12AB.C-9');
  assert.equal(parseWaybillSearch('ab'), 'SHORT');
  for (const bad of ['GHN_1', '50%', 'ABC*', 'Đơn hàng', 'x'.repeat(65)])
    assert.equal(parseWaybillSearch(bad), 'INVALID', bad);
  assert.equal(parseWaybillSearch('x'.repeat(64)), 'X'.repeat(64));
});

test('AC-EXC-02-19: tabs, search and old URLs map both ways', () => {
  const read = readWorkboxQuery('?status_group=RETURNS&q=ghn12&carrier_code=GHN&page=2');
  assert.deepEqual(read, {
    filters: { ...NONE, status_group: 'RETURNS', q: 'GHN12', carrier_code: 'GHN' },
    page: 2,
  });
  assert.equal(
    writeWorkboxSearch('?keep=1', read.filters, 1),
    '?keep=1&status_group=RETURNS&q=GHN12&carrier_code=GHN'
  );
  assert.equal(
    workboxParams(read.filters, 1, 50).toString(),
    'page=1&page_size=50&status_group=RETURNS&q=GHN12&carrier_code=GHN'
  );
  // The default tab is the API default: never written, and read back as no group.
  assert.deepEqual(readWorkboxQuery('?status_group=NEEDS_ACTION').filters, NONE);
  // An old single-state link keeps working; a group beside it is dropped (never both, D20).
  assert.deepEqual(readWorkboxQuery('?status=RESCUED&status_group=ALL').filters, {
    ...NONE,
    status: 'RESCUED',
  });
  // Values the API would refuse never reach it.
  for (const search of ['?q=ab', '?q=50%25', '?status_group=OPEN', '?q=a&q=b'])
    assert.deepEqual(readWorkboxQuery(search).filters, NONE, search);
  assert.equal(isFiltered({ ...NONE, status_group: 'ALL' }), false);
  assert.equal(isFiltered({ ...NONE, q: 'GHN' }), true);
});

test('AC-EXC-02-19: the summary query is the list query without paging or state', () => {
  const filters: WorkboxFilters = {
    ...NONE,
    status: 'OPEN',
    q: 'GHN1',
    due_state: 'OVERDUE',
    cod_min: 1,
  };
  assert.equal(summaryParams(filters).toString(), 'q=GHN1&due_state=OVERDUE&cod_min=1');
  assert.equal(summaryParams({ ...NONE, status_group: 'ALL' }).toString(), '');
});

test('AC-EXC-02-19: tabs switch the state; the default tab sends none', () => {
  assert.equal(activeGroup(NONE), 'NEEDS_ACTION');
  assert.equal(activeGroup({ ...NONE, status: 'RESCUED' }), null);
  assert.deepEqual(withGroup({ ...NONE, status: 'RESCUED' }, 'RETURNS'), {
    ...NONE,
    status_group: 'RETURNS',
  });
  assert.deepEqual(withGroup({ ...NONE, status_group: 'ALL', q: 'GHN' }, 'NEEDS_ACTION'), {
    ...NONE,
    q: 'GHN',
  });
});

test('AC-EXC-02-19: a row must belong to the tab it was asked for', () => {
  const returns: WorkboxFilters = { ...NONE, status_group: 'RETURNS' };
  assert.ok(decodeWorkbox(page([item({ status: 'RETURNED' })]), 1, returns));
  assert.ok(decodeWorkbox(page([item({ status: 'RETURNING' })]), 1, returns));
  assert.equal(decodeWorkbox(page([item({ status: 'OPEN' })]), 1, returns), null);
  const waiting: WorkboxFilters = { ...NONE, status_group: 'WAITING_REATTEMPT' };
  assert.ok(decodeWorkbox(page([item({ status: 'REATTEMPT_REQUESTED' })]), 1, waiting));
  assert.equal(decodeWorkbox(page([item({ status: 'RESCUED' })]), 1, waiting), null);
  const all: WorkboxFilters = { ...NONE, status_group: 'ALL' };
  assert.ok(decodeWorkbox(page([item({ status: 'UNRESOLVED' })]), 1, all));
  assert.equal(decodeWorkbox(page([item({ status: 'UNRESOLVED' })]), 1, NONE), null);
  // The search must match the row's waybill (D19 extended to D21).
  assert.ok(decodeWorkbox(page([item()]), 1, { ...NONE, q: 'N1234' }));
  assert.equal(decodeWorkbox(page([item()]), 1, { ...NONE, q: 'VTP' }), null);
});

test('AC-EXC-02-20: the summary decoder is strict', () => {
  assert.deepEqual(decodeSummary(summary()), summary().data);
  const bad: [string, unknown][] = [
    [
      'missing tab',
      summary({ status_groups: { NEEDS_ACTION: 1, RESCUED: 0, RETURNS: 0, ALL: 1 } }),
    ],
    ['extra tab', summary({ status_groups: { ...summary().data.status_groups, OPEN: 1 } })],
    ['negative count', summary({ unassigned: -1 })],
    ['fractional COD', summary({ open_cod_total: 10.5 })],
    ['unsafe COD', summary({ open_cod_total: 2 ** 53 })],
    ['string count', summary({ due_states: { OVERDUE: '1', DUE_SOON: 0, ON_TRACK: 0 } })],
    ['extra data key', summary({ shops: 1 })],
    [
      'bad clock',
      { ...summary(), meta: { correlation_id: 'c', evaluated_at: '2026-02-30T00:00:00Z' } },
    ],
    ['extra envelope key', { ...summary(), error: null }],
    ['no body', null],
  ];
  for (const [name, body] of bad) assert.equal(decodeSummary(body), null, name);
});

test('AC-EXC-02-21: chips name each applied filter and remove it; "Xóa lọc" keeps the tab', () => {
  const filters: WorkboxFilters = {
    type: 'DELIVERY_FAIL',
    status: '',
    status_group: 'ALL',
    q: 'GHN12',
    carrier_code: 'JT',
    assigned_to: SELF,
    due_state: 'OVERDUE',
    warehouse_id: WH,
    cod_min: 500_000,
    cod_max: 2_000_000,
    max_age_hours: 72,
    min_attempts: 1,
  };
  const chips = activeChips(filters, {
    userId: SELF,
    warehouseName: (id) => (id === WH ? 'Kho Hà Nội' : null),
  });
  assert.deepEqual(
    chips.map((chip) => chip.label),
    [
      'Mã vận đơn: GHN12',
      'Loại: Giao thất bại',
      'Hãng: J&T Express',
      'Tôi phụ trách',
      'Mức gấp: Quá hạn',
      'Kho: Kho Hà Nội',
      'COD: 500.000 ₫ – 2.000.000 ₫',
      'Tuổi đến 72 giờ',
      'Giao thất bại từ 1 lần',
    ]
  );
  const cod = chips.find((chip) => chip.id === 'cod_min')!;
  const withoutCod = removeChip(filters, cod);
  assert.equal(withoutCod.cod_min, undefined);
  assert.equal(withoutCod.cod_max, undefined);
  assert.equal(removeChip(filters, chips[1]).type, '');
  assert.deepEqual(clearFilters(filters), { ...NONE, status_group: 'ALL' });
  assert.deepEqual(clearFilters({ ...NONE, status: 'RESCUED', q: 'GHN' }), NONE);
  const other = activeChips(
    { ...NONE, assigned_to: '22222222-2222-4222-8222-222222222222' },
    { userId: SELF, warehouseName: () => null }
  );
  assert.equal(other[0].label, 'Người xử lý: Nhân viên khác');
  const named = activeChips(
    { ...NONE, assigned_to: '22222222-2222-4222-8222-222222222222' },
    { userId: SELF, ownerName: () => 'Lan Kho', warehouseName: () => null }
  );
  assert.equal(named[0].label, 'Người xử lý: Lan Kho');
  assert.equal(
    activeChips(
      { ...NONE, assigned_to: UNASSIGNED, warehouse_id: WH },
      {
        userId: null,
        warehouseName: () => null,
      }
    )
      .map((chip) => chip.label)
      .join('|'),
    'Chưa có người xử lý|Kho: 40000000'
  );
});

test('AC-EXC-02-21: a card applies its filter on the open tab and a second press removes it', () => {
  const card = (id: string) => SUMMARY_CARDS.find((c) => c.id === id)!;
  const onReturns: WorkboxFilters = { ...NONE, status_group: 'RETURNS', carrier_code: 'GHN' };
  const overdue = card('overdue').toggle(onReturns);
  assert.deepEqual(overdue, { ...NONE, carrier_code: 'GHN', due_state: 'OVERDUE' });
  assert.ok(card('overdue').active(overdue));
  assert.deepEqual(card('overdue').toggle(overdue), { ...NONE, carrier_code: 'GHN' });
  assert.equal(card('due-soon').toggle(overdue).due_state, 'DUE_SOON');
  assert.equal(card('unassigned').toggle(NONE).assigned_to, UNASSIGNED);
  const cod = card('cod').toggle({ ...NONE, cod_max: 10 });
  assert.deepEqual(cod, { ...NONE, cod_min: 1 });
  assert.deepEqual(card('cod').toggle(cod), NONE);
  const counts = decodeSummary(summary())!;
  assert.deepEqual(
    SUMMARY_CARDS.map((c) => c.value(counts)),
    ['1', '3', '7', '1.140.000 ₫']
  );
});

test('AC-EXC-02-21: time to the deadline is read at the server clock', () => {
  const now = '2026-12-10T09:00:00Z';
  assert.equal(formatDueIn('2026-12-10T09:45:00Z', now), 'Còn 45 phút');
  assert.equal(formatDueIn('2026-12-10T12:00:00Z', now), 'Còn 3 giờ');
  assert.equal(formatDueIn('2026-12-12T10:00:00Z', now), 'Còn 2 ngày 1 giờ');
  assert.equal(formatDueIn('2026-12-10T07:00:00Z', now), 'Quá hạn 2 giờ');
  assert.equal(formatDueIn('2026-12-10T09:00:00Z', now), 'Quá hạn 0 phút');
  assert.equal(formatDueIn('not a time', now), '—');
});

test('AC-EXC-02-23: owner names are decoded strictly and never replaced by an id', () => {
  const named = decodeWorkbox(
    {
      ...page([item()]),
      meta: { ...page([]).meta, assignee_names: { [SELF.toUpperCase()]: 'Lan' } },
    },
    1,
    NONE
  );
  assert.deepEqual(named?.assigneeNames, { [SELF.toLowerCase()]: 'Lan' });
  assert.deepEqual(decodeWorkbox(page([item()]), 1, NONE)?.assigneeNames, {});
  for (const bad of [{ x: 'Lan' }, { [SELF]: '' }, { [SELF]: 7 }, ['Lan'], 'Lan'])
    assert.equal(
      decodeWorkbox(
        { ...page([item()]), meta: { ...page([]).meta, assignee_names: bad } },
        1,
        NONE
      ),
      null
    );
  assert.deepEqual(
    decodeAssignees({ data: [{ id: SELF.toUpperCase(), display_name: 'Lan' }], meta: {} }),
    [{ id: SELF.toLowerCase(), name: 'Lan' }]
  );
  for (const bad of [
    { data: [{ id: SELF, display_name: 'Lan', email: 'a@b' }] },
    { data: [{ id: 'u1', display_name: 'Lan' }] },
    { data: [{ id: SELF, display_name: '' }] },
    { data: 'x' },
    null,
  ])
    assert.equal(decodeAssignees(bad), null);
});

test('AC-EXC-02-23: one primary row action by state, the rest in the menu; short due text', () => {
  const ids = (it: ReturnType<typeof item>) => {
    const { primary, more } = actionsFor(it as never);
    return [primary.id, ...more.map((a) => a.id)];
  };
  assert.deepEqual(ids(item()), ['assign', 'redeliver', 'track']);
  assert.deepEqual(ids(item({ assigned_to: SELF })), ['redeliver', 'assign', 'track']);
  assert.deepEqual(ids(item({ status: 'RESCUED', assigned_to: SELF })), [
    'track',
    'assign',
    'redeliver',
  ]);
  const now = '2026-12-10T09:00:00Z';
  assert.equal(formatDueShort('2026-12-10T07:00:00Z', now), 'trễ 2g');
  assert.equal(formatDueShort('2026-12-10T09:45:00Z', now), 'còn 45ph');
  assert.equal(formatDueShort('2026-12-12T10:00:00Z', now), 'còn 2n 1g');
  assert.equal(formatDueShort('bad', now), '—');
});
