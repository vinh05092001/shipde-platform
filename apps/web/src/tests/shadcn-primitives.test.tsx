import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pencil, Truck } from 'lucide-react';

import { Avatar, initialsOf } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button, IconButton } from '@/components/ui/button';
import { Calendar, formatMonthCaption } from '@/components/ui/calendar';
import { CarrierChip, carrierInfo } from '@/components/ui/carrier-chip';
import {
  DATE_RANGE_PRESETS,
  DateRangePicker,
  formatDay,
  formatDayRange,
  matchingPreset,
  parseIsoDay,
  pickDay,
  presetRange,
  toIsoDay,
  vietnamCalendarToday,
} from '@/components/ui/date-range-picker';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

// FEAT-COM-13: shadcn/ui primitives on the Ship Dễ tokens, and the DateRangePicker.

const TODAY = new Date(2026, 11, 10); // 10/12/2026, a Thursday

test('cn joins classes and lets a later Tailwind utility win', () => {
  assert.equal(cn('px-2 py-1', false && 'hidden', 'px-4'), 'py-1 px-4');
  assert.equal(cn('btn-primary', 'min-h-8'), 'btn-primary min-h-8');
});

test('the shadcn theme maps every variable onto an existing token and adds no colour', () => {
  const css = readFileSync(
    fileURLToPath(new URL('../app/shadcn-theme.css', import.meta.url)),
    'utf8'
  );
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'no hex colours in the bridge');
  assert.doesNotMatch(css, /\b(?:rgb|hsl|oklch)a?\(/i, 'no raw colour functions');
  for (const [name, token] of [
    ['background', 'bg-app'],
    ['card', 'bg-card'],
    ['popover', 'bg-card'],
    ['muted-foreground', 'text-muted'],
    ['destructive', 'status-risk-text'],
    ['border', 'border-card'],
    ['input', 'control-border'],
    ['ring', 'border-focus'],
    ['selected', 'surface-brand'],
  ]) {
    assert.match(css, new RegExp(`\\n\\s*--${name}: var\\(--${token}\\);`), `--${name}`);
  }
  const globals = readFileSync(
    fileURLToPath(new URL('../app/globals.css', import.meta.url)),
    'utf8'
  );
  assert.match(globals, /@import 'tailwindcss';\n@import '\.\/shadcn-theme\.css';/);
});

test('Button maps shadcn variants onto the shared .btn classes and defaults to type="button"', () => {
  const primary = renderToStaticMarkup(<Button>Tạo đơn</Button>);
  assert.match(
    primary,
    /^<button data-slot="button" data-variant="default" class="[^"]*btn-primary[^"]*" type="button">Tạo đơn<\/button>$/
  );
  assert.match(renderToStaticMarkup(<Button variant="secondary">Xuất</Button>), /btn-secondary/);
  assert.match(
    renderToStaticMarkup(<Button variant="destructive">Tạm dừng</Button>),
    /btn-danger"/
  );
  assert.match(
    renderToStaticMarkup(<Button variant="destructive-solid">Xóa</Button>),
    /btn-danger-solid/
  );
  assert.match(renderToStaticMarkup(<Button variant="ghost">Bỏ qua</Button>), /btn-ghost/);
  assert.match(renderToStaticMarkup(<Button type="submit">Lưu</Button>), /type="submit"/);
  const link = renderToStaticMarkup(
    <Button asChild variant="secondary">
      <span id="van-don">Vận đơn</span>
    </Button>
  );
  assert.match(
    link,
    /^<span id="van-don" data-slot="button" data-variant="secondary" class="[^"]*btn-secondary">/
  );
  assert.doesNotMatch(link, /type=/);
});

test('IconButton needs a name, hides its icon and opens a tooltip with the same text', () => {
  const html = renderToStaticMarkup(<IconButton icon={Pencil} aria-label="Sửa nhân viên" />);
  assert.match(html, /aria-label="Sửa nhân viên"/);
  assert.match(html, /class="[^"]*btn-ghost[^"]*size-10/);
  assert.match(html, /<svg[^>]*aria-hidden="true"/);
  assert.match(html, /data-state="closed"/, 'Radix tooltip trigger');
});

test('Badge and StatusBadge carry text, tone class and an optional leading icon', () => {
  assert.match(renderToStaticMarkup(<Badge tone="ok">Đã giao</Badge>), /badge-ok">Đã giao</);
  assert.match(renderToStaticMarkup(<Badge>Đã đóng</Badge>), /badge-neutral/);
  const auto = renderToStaticMarkup(<StatusBadge tone="risk" label="Quá hạn" icon="auto" />);
  assert.match(auto, /<svg[^>]*aria-hidden="true"[^>]*>.*<\/svg>Quá hạn<\/span>$/);
  assert.doesNotMatch(auto, /status-dot/);
  const custom = renderToStaticMarkup(<StatusBadge tone="info" label="Đang giao" icon={Truck} />);
  assert.match(custom, /lucide-truck/);
  assert.match(renderToStaticMarkup(<StatusBadge tone="neutral" label="Nháp" />), /badge-neutral/);
});

test('Avatar shows up to two initials and is hidden unless it stands alone', () => {
  assert.equal(initialsOf('Nguyễn Văn An'), 'NA');
  assert.equal(initialsOf('đức'), 'Đ');
  assert.equal(initialsOf('  '), '?');
  assert.match(renderToStaticMarkup(<Avatar name="Trần Bình" />), /aria-hidden="true"[^>]*>TB</);
  assert.match(
    renderToStaticMarkup(<Avatar name="Trần Bình" label="Trần Bình" />),
    /role="img" aria-label="Trần Bình"/
  );
});

test('CarrierChip shows a short mark and the carrier name', () => {
  assert.deepEqual(carrierInfo('VIETTEL_POST'), { mark: 'VTP', name: 'Viettel Post' });
  assert.deepEqual(carrierInfo('jt'), { mark: 'J&T', name: 'J&T Express' });
  assert.equal(carrierInfo(null).name, 'Chưa rõ hãng');
  const html = renderToStaticMarkup(<CarrierChip code="GHTK" />);
  assert.match(html, /aria-hidden="true"[^>]*>GHTK<\/span><span class="truncate">GHTK<\/span>/);
  const compact = renderToStaticMarkup(<CarrierChip code="JT" compact />);
  assert.match(compact, /title="J&amp;T Express"/);
  assert.match(compact, /<span class="sr-only">J&amp;T Express<\/span>/);
});

test('EmptyState kinds pick a Vietnamese default title, tone and role', () => {
  const filtered = renderToStaticMarkup(<EmptyState kind="filtered" variant="plain" />);
  assert.match(filtered, /data-kind="filtered"/);
  assert.match(filtered, /Không có kết quả với bộ lọc này/);
  const clear = renderToStaticMarkup(<EmptyState kind="all-clear" />);
  assert.match(clear, /Không có việc cần xử lý/);
  const error = renderToStaticMarkup(
    <EmptyState kind="error" description="Dữ liệu không thay đổi." details="Mã tra cứu: abc" />
  );
  assert.match(error, /role="alert"/);
  assert.match(error, /<summary>Chi tiết kỹ thuật<\/summary>.*Mã tra cứu: abc/);
  assert.match(
    renderToStaticMarkup(<EmptyState kind="forbidden" />),
    /Bạn chưa có quyền xem mục này/
  );
});

test('Tabs render a named tablist with selected state and counts', () => {
  const html = renderToStaticMarkup(
    <Tabs defaultValue="open">
      <TabsList aria-label="Trạng thái">
        <TabsTrigger value="open" count={12}>
          Cần xử lý
        </TabsTrigger>
        <TabsTrigger value="all">Tất cả</TabsTrigger>
      </TabsList>
      <TabsContent value="open">Danh sách</TabsContent>
    </Tabs>
  );
  assert.match(html, /role="tablist"[^>]*aria-label="Trạng thái"/);
  assert.match(html, /role="tab" aria-selected="true"[^>]*data-state="active"/);
  assert.match(html, /Cần xử lý<span data-slot="tabs-count"[^>]*>12<\/span>/);
  assert.match(html, /role="tabpanel"[^>]*>Danh sách</);
});

test('Calendar is Vietnamese: Monday first, T2…CN headers, numeric caption and labels', () => {
  assert.equal(formatMonthCaption(TODAY), 'Tháng 12/2026');
  const html = renderToStaticMarkup(<Calendar mode="single" month={TODAY} today={TODAY} />);
  assert.match(html, />Tháng 12\/2026</);
  const weekdays = [...html.matchAll(/<th[^>]*aria-label="[^"]*"[^>]*>([^<]+)<\/th>/g)].map(
    (m) => m[1]
  );
  assert.deepEqual(weekdays, ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']);
  assert.match(html, /aria-label="Đến tháng trước"/);
  assert.match(html, /aria-label="Đến tháng tiếp theo"/);
  assert.match(html, /aria-label="Hôm nay, [^"]*2026"/);
});

test('date helpers keep local calendar days and print dd/MM/yyyy', () => {
  assert.equal(toIsoDay(new Date(2026, 0, 5, 0, 30)), '2026-01-05');
  assert.equal(parseIsoDay('2026-02-30'), undefined);
  assert.equal(parseIsoDay('26-02-03'), undefined);
  assert.equal(formatDay(parseIsoDay('2026-02-03') as Date), '03/02/2026');
  assert.equal(formatDayRange({ from: '2026-12-01', to: '2026-12-10' }), '01/12/2026 – 10/12/2026');
  assert.equal(formatDayRange({ from: '2026-12-10', to: '2026-12-10' }), '10/12/2026');
  assert.equal(formatDayRange({ from: '2026-12-10' }), '');
});

test('presets count back from today, inclusive, and are recognised in a value', () => {
  assert.deepEqual(
    DATE_RANGE_PRESETS.map((p) => p.label),
    ['Hôm nay', '7 ngày', '30 ngày', 'Tháng này']
  );
  assert.deepEqual(presetRange('today', TODAY), { from: '2026-12-10', to: '2026-12-10' });
  assert.deepEqual(presetRange('last7', TODAY), { from: '2026-12-04', to: '2026-12-10' });
  assert.deepEqual(presetRange('last30', TODAY), { from: '2026-11-11', to: '2026-12-10' });
  assert.deepEqual(presetRange('thisMonth', TODAY), { from: '2026-12-01', to: '2026-12-10' });
  assert.deepEqual(presetRange('last7', new Date(2027, 0, 3)), {
    from: '2026-12-28',
    to: '2027-01-03',
  });
  assert.equal(matchingPreset({ from: '2026-12-04', to: '2026-12-10' }, TODAY), 'last7');
  assert.equal(matchingPreset({ from: '2026-12-05', to: '2026-12-10' }, TODAY), undefined);
});

test('Vietnam presets use the next civil day while the browser calendar is still on UTC', () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const instant = new Date('2026-12-10T18:30:00Z');
    assert.equal(toIsoDay(instant), '2026-12-10');
    const today = vietnamCalendarToday(instant);
    assert.deepEqual(presetRange('today', today), { from: '2026-12-11', to: '2026-12-11' });
    assert.deepEqual(presetRange('last7', today), { from: '2026-12-05', to: '2026-12-11' });
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test('picking days commits exactly once per finished range, never on the first click', () => {
  const commits: unknown[] = [];
  let draft = {};
  for (const day of ['2026-12-08', '2026-12-03', '2026-12-20', '2026-12-20']) {
    const next = pickDay(draft, day);
    draft = next.draft;
    if (next.commit) commits.push(next.commit);
  }
  // 08 starts, 03 completes (ends swapped), 20 starts over, 20 again is a one-day range.
  assert.deepEqual(commits, [
    { from: '2026-12-03', to: '2026-12-08' },
    { from: '2026-12-20', to: '2026-12-20' },
  ]);
  // A complete draft (the committed value on opening) restarts on the next click.
  assert.deepEqual(pickDay({ from: '2026-12-01', to: '2026-12-05' }, '2026-12-09'), {
    draft: { from: '2026-12-09' },
  });
});

test('DateRangePicker trigger names the control and its committed value', () => {
  const empty = renderToStaticMarkup(
    <DateRangePicker onChange={() => {}} today={TODAY} testId="drp" />
  );
  assert.match(empty, /aria-label="Khoảng ngày: Chọn khoảng ngày"/);
  assert.match(empty, /data-empty="true"/);
  assert.match(empty, /aria-haspopup="dialog" aria-expanded="false"/);
  const set = renderToStaticMarkup(
    <DateRangePicker
      label="Ngày tạo"
      value={{ from: '2026-12-04', to: '2026-12-10' }}
      onChange={() => {}}
      today={TODAY}
    />
  );
  assert.match(set, /aria-label="Ngày tạo: 04\/12\/2026 – 10\/12\/2026"/);
  assert.match(set, />04\/12\/2026 – 10\/12\/2026<\/span>/);
});

test('FilterBar date-range field: one picker for two keys, one chip, chip removal clears both', () => {
  const html = renderToStaticMarkup(
    <FilterBar
      label="Lọc vận đơn"
      idPrefix="f"
      fields={[
        {
          id: 'created_from',
          toId: 'created_to',
          kind: 'date-range',
          label: 'Ngày tạo',
          value: '2026-12-04',
          toValue: '2026-12-10',
        },
      ]}
      onChange={() => {}}
      onRangeChange={() => {}}
      onClear={() => {}}
    />
  );
  assert.match(
    html,
    /<label for="f-created_from">Ngày tạo<\/label><button[^>]*id="f-created_from"/
  );
  assert.match(html, /aria-label="Ngày tạo: 04\/12\/2026 – 10\/12\/2026"/);
  assert.match(
    html,
    /data-testid="f-chip-created_from"><span>Ngày tạo: 04\/12\/2026 – 10\/12\/2026<\/span>/
  );
  assert.doesNotMatch(html, /type="date"/);
});
