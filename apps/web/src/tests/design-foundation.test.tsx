import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Package, Truck } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar, type FilterField, isCompleteDate } from '@/components/ui/FilterBar';
import { isDay } from '@/features/shipment-list/api';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, shipmentStatusTone, userStatusTone } from '@/components/ui/StatusBadge';

// FEAT-COM-11 design foundation (10/12): tokens and the shared building blocks.

const css = readFileSync(fileURLToPath(new URL('../app/globals.css', import.meta.url)), 'utf8');
const token = (name: string): string => {
  const value = new RegExp(`\\n\\s*--${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
  assert.ok(value, `token --${name} is declared`);
  const ref = /^var\(--([a-z0-9-]+)\)$/.exec(value);
  return ref ? token(ref[1]) : value;
};
const luminance = (hex: string) => {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('the canvas is a visibly tinted warm grey, distinct from the white card', () => {
  assert.equal(token('bg-app'), '#f3f1ed');
  assert.equal(token('bg-card'), '#fff');
  assert.ok(contrast(token('bg-app'), '#ffffff') > 1.1, 'canvas and card must differ');
  for (const name of ['shadow-card', 'shadow-card-hover', 'border-card', 'section-header-bg']) {
    assert.ok(token(name));
  }
  assert.match(
    css,
    /\.modern-card \{\n {2}background: var\(--bg-card\);\n {2}border: 1px solid var\(--border-card\);\n {2}box-shadow: var\(--shadow-card\);/
  );
});

test('every text token keeps WCAG AA (4.5:1) on the canvas, the card and the brand surface', () => {
  const texts = [
    'text-primary',
    'text-secondary',
    'text-muted',
    'primary',
    'surface-brand-text',
    'status-ok-text',
    'status-warn-text',
    'status-risk-text',
    'status-info-text',
  ];
  for (const bg of [
    'bg-app',
    'bg-card',
    'bg-stripe',
    'surface-brand',
    'surface-brand-strong',
    'section-header-bg',
    'bg-hover',
  ]) {
    for (const text of texts) {
      const ratio = contrast(token(text), token(bg));
      assert.ok(ratio >= 4.5, `--${text} on --${bg} is ${ratio.toFixed(2)}:1`);
    }
  }
  // Controls keep 3:1 against the canvas (WCAG 1.4.11).
  assert.ok(contrast(token('control-border'), token('bg-app')) >= 3);
});

test('PageHeader keeps the bare title row and adds description, icon and ordered actions', () => {
  const bare = renderToStaticMarkup(<PageHeader title="Tổng quan" />);
  assert.match(
    bare,
    /^<header[^>]*><h1 class="text-\(--text-primary\)">Tổng quan<\/h1><\/header>$/
  );

  const full = renderToStaticMarkup(
    <PageHeader
      title="Danh sách vận đơn"
      description="Mới nhất trước."
      icon={Truck}
      secondaryActions={<button type="button">Xuất</button>}
      primaryAction={<span>Tạo</span>}
    />
  );
  assert.match(full, /class="page-header-icon"[^>]*><svg/);
  assert.match(
    full,
    /<h1[^>]*>Danh sách vận đơn<\/h1><p class="page-header-description clamp-2" title="Mới nhất trước.">Mới nhất trước.<\/p>/
  );
  assert.ok(full.indexOf('Xuất') < full.indexOf('Tạo'), 'secondary actions come first');
  assert.equal(full.match(/<h1/g)?.length, 1);
});

test('SectionCard names its region by the header title, or by ariaLabel without one', () => {
  const titled = renderToStaticMarkup(
    <SectionCard
      title="Vận đơn"
      description="Tất cả"
      actions={<button type="button">Tải lại</button>}
    >
      <p>body</p>
    </SectionCard>
  );
  const labelledBy = /aria-labelledby="([^"]+)"/.exec(titled)?.[1];
  assert.ok(labelledBy);
  // Built from the shadcn Card parts: the title is the card's h2 and names the section.
  assert.match(titled, /^<section aria-labelledby="[^"]+" data-slot="card" class="section-card">/);
  assert.match(
    titled,
    new RegExp(
      `<h2 data-slot="card-title" class="console-card-title" id="${labelledBy}">Vận đơn</h2>`
    )
  );
  assert.match(titled, /class="section-card-header"/);
  assert.match(titled, /class="section-card-body min-w-0"><p>body<\/p>/);

  const bare = renderToStaticMarkup(
    <SectionCard ariaLabel="Bộ lọc" flush>
      <p>body</p>
    </SectionCard>
  );
  assert.match(bare, /aria-label="Bộ lọc"/);
  assert.doesNotMatch(bare, /section-card-header|section-card-body/);
});

test('StatCard renders a named group, a toggle with aria-pressed, or a link', () => {
  const group = renderToStaticMarkup(
    <StatCard
      label="Đơn hôm nay"
      value="1.204"
      valueText="1.204"
      tone="brand"
      icon={Package}
      hint="7 ngày: 8.000"
    />
  );
  assert.match(
    group,
    /role="group" aria-label="Đơn hôm nay: 1.204" class="stat-card" data-tone="brand"/
  );
  assert.match(group, /class="stat-card-chip"/);
  assert.match(group, /7 ngày: 8.000/);

  const toggle = renderToStaticMarkup(
    <StatCard label="Quá hạn" value={3} tone="risk" onClick={() => {}} pressed />
  );
  assert.match(
    toggle,
    /<button type="button" class="stat-card" data-tone="risk" aria-pressed="true"/
  );

  const link = renderToStaticMarkup(<StatCard label="Hoàn" value={2} href="/returns" />);
  assert.match(link, /<a class="stat-card" data-tone="neutral" href="\/returns"/);
});

const FIELDS: FilterField[] = [
  { id: 'q', kind: 'search', label: 'Tìm mã', value: 'GHN1', appliedValue: 'GHN1' },
  {
    id: 'status',
    kind: 'select',
    label: 'Trạng thái',
    value: 'DELIVERED',
    allLabel: 'Tất cả trạng thái',
    options: [{ value: 'DELIVERED', label: 'Đã giao' }],
  },
  { id: 'from', kind: 'date', label: 'Từ ngày', value: '', advanced: true },
  {
    id: 'to',
    kind: 'date',
    label: 'Đến ngày',
    value: '2026-12-01',
    appliedValue: '',
    advanced: true,
    error: 'Sai ngày.',
  },
];

test('FilterBar: main row, advanced disclosure, chips for filters in force and Xóa lọc', () => {
  const html = renderToStaticMarkup(
    <FilterBar
      label="Lọc vận đơn"
      idPrefix="f"
      fields={FIELDS}
      onChange={() => {}}
      onClear={() => {}}
    />
  );
  assert.match(html, /<form aria-label="Lọc vận đơn" data-testid="f-form" class="filter-bar"/);
  assert.match(html, /class="filter-bar-search-box"><svg[^>]*aria-hidden="true"/);
  assert.match(html, /<label for="f-q">Tìm mã<\/label>/);
  assert.match(html, /<option value="">Tất cả trạng thái<\/option>/);
  // A field with an error opens the disclosure and describes the error.
  assert.match(html, /aria-expanded="true" aria-controls="f-advanced" data-testid="f-more"/);
  assert.match(html, /id="f-advanced" class="filter-bar-advanced"(?! hidden)/);
  assert.match(html, /id="f-to"[^>]*aria-invalid="true" aria-describedby="f-to-error"/);
  assert.match(html, /<span id="f-to-error"[^>]*>Sai ngày.<\/span>/);
  // Chips show applied values with option labels; the refused date has no chip.
  assert.match(
    html,
    /data-testid="f-chip-q"><span>Tìm mã: GHN1<\/span><button type="button" aria-label="Bỏ lọc Tìm mã: GHN1"/
  );
  assert.match(html, /data-testid="f-chip-status"><span>Trạng thái: Đã giao<\/span>/);
  assert.doesNotMatch(html, /f-chip-to/);
  assert.match(html, /data-testid="f-clear"[^>]*>.*Xóa lọc/);
  // No "Lọc" submit step: every change applies on its own.
  assert.doesNotMatch(html, /type="submit"/);
});

test('FilterBar without values hides chips, Xóa lọc and the closed disclosure', () => {
  const empty = FIELDS.map((field) => ({
    ...field,
    value: '',
    appliedValue: '',
    error: undefined,
  }));
  const html = renderToStaticMarkup(
    <FilterBar label="Lọc" idPrefix="f" fields={empty} onChange={() => {}} onClear={() => {}} />
  );
  assert.doesNotMatch(html, /f-clear|filter-chip/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /id="f-advanced" class="filter-bar-advanced" hidden=""/);
});

test('EmptyState: brand icon, text, action; plain variant has no card chrome', () => {
  const card = renderToStaticMarkup(
    <EmptyState
      icon={Truck}
      title="Chưa có vận đơn"
      description="Sẽ hiện ở đây."
      action={<span>Tạo</span>}
    />
  );
  assert.match(card, /class="modern-card console-empty"/);
  assert.match(card, /class="empty-state-icon"/);
  assert.match(card, /<span>Tạo<\/span><\/section>$/);
  const plain = renderToStaticMarkup(
    <EmptyState icon={Truck} title="Trống" description="—" variant="plain" />
  );
  assert.match(plain, /^<section class="console-empty"/);
});

test('StatusBadge maps tones onto the status token badges and always shows the label', () => {
  const html = renderToStaticMarkup(
    <StatusBadge tone="risk" label="Thất lạc" status="LOST" testId="b" />
  );
  // Built on the shadcn Badge primitive: the tone picks the status class, the label stays nowrap.
  assert.match(
    html,
    /^<span data-slot="badge" class="whitespace-nowrap [^"]* badge-risk" data-tone="risk" data-status="LOST" data-testid="b">/
  );
  assert.match(html, /class="status-dot"><\/span>Thất lạc/);
  assert.match(renderToStaticMarkup(<StatusBadge tone="brand" label="Đang giao" />), /badge-brand/);
  assert.equal(shipmentStatusTone('DELIVERED'), 'ok');
  assert.equal(shipmentStatusTone('OUT_FOR_DELIVERY'), 'brand');
  assert.equal(shipmentStatusTone('RETURNING'), 'warn');
  assert.equal(shipmentStatusTone('DAMAGED'), 'risk');
  assert.equal(shipmentStatusTone('UNKNOWN'), 'neutral');
  assert.equal(userStatusTone('ACTIVE'), 'ok');
  assert.equal(userStatusTone('DISABLED'), 'risk');
  assert.equal(userStatusTone('INVITED'), 'brand');
});

test('dates commit only when complete: partial years typed by keyboard never apply', () => {
  for (const partial of ['', '0002-12-09', '0020-12-09', '0202-12-09', '2026-02-30', '2026-13-01'])
    assert.equal(isCompleteDate(partial), false, partial);
  for (const full of ['2026-12-09', '2024-02-29', '1000-01-01']) assert.ok(isCompleteDate(full));
  assert.equal(isDay('0202-12-09'), false);
  assert.ok(isDay('2026-12-09'));
});
