import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getAccountTargets, getNavigation } from '@/components/shell/navigation';
import { renderDataTableBody } from '@/components/data-table/DataTableBody';

// FEAT-COM-13 navy theme (10/12): navy sidebar, teal secondary hue and Be Vietnam Pro.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const css = read('../app/globals.css');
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

test('the sidebar is navy with the approved palette', () => {
  assert.equal(token('sidebar-bg'), '#0e1a2b');
  assert.equal(token('sidebar-hover'), '#16263b');
  assert.equal(token('sidebar-active-bg'), '#22364f');
  assert.equal(token('sidebar-active-bar'), '#ef6a34');
  assert.equal(token('sidebar-text'), '#c4cfdd');
  assert.equal(token('sidebar-muted'), '#8495ab');
  assert.equal(token('status-info-text'), '#0f766e');
  assert.equal(token('border-card'), '#e4dfd8');
});

test('sidebar text, labels, badges and focus rings keep WCAG AA on navy', () => {
  for (const bg of ['sidebar-bg', 'sidebar-hover', 'sidebar-active-bg']) {
    for (const text of ['sidebar-text', 'sidebar-text-strong', 'sidebar-active-text']) {
      const ratio = contrast(token(text), token(bg));
      assert.ok(ratio >= 4.5, `--${text} on --${bg} is ${ratio.toFixed(2)}:1`);
    }
    // Focus ring and the active bar are non-text marks: 3:1 (WCAG 1.4.11).
    assert.ok(contrast(token('sidebar-focus'), token(bg)) >= 3, `focus ring on --${bg}`);
  }
  for (const bg of ['sidebar-bg', 'sidebar-hover']) {
    const ratio = contrast(token('sidebar-muted'), token(bg));
    assert.ok(ratio >= 4.5, `group label on --${bg} is ${ratio.toFixed(2)}:1`);
  }
  assert.ok(contrast(token('sidebar-active-bar'), token('sidebar-bg')) >= 3);
  assert.ok(contrast(token('sidebar-badge-text'), token('sidebar-badge-bg')) >= 4.5);
  // The logo letter is 19px bold, which WCAG counts as large text (3:1).
  assert.ok(contrast(token('sidebar-brand-text'), token('sidebar-brand-bg')) >= 3);
  assert.match(css, /\.shell-brand-icon \{[^}]*font-size: 19px;[^}]*\}/);
});

test('the navy panel also covers the mobile drawer and its focus ring', () => {
  assert.match(
    css,
    /\.shell-modal:has\(> \.shell-mobile-nav\) \{[^}]*background: var\(--sidebar-bg\);/
  );
  assert.match(
    css,
    /:is\(\.shell-sidebar, \.shell-mobile-nav\) :is\(a, button, summary\):focus-visible \{\n {2}outline-color: var\(--sidebar-focus\);/
  );
});

test('Be Vietnam Pro is the UI font, self-hosted with the Vietnamese subset', () => {
  const layout = read('../app/layout.tsx');
  assert.match(
    layout,
    /Be_Vietnam_Pro\(\{\n {2}subsets: \['latin', 'vietnamese'\],\n {2}weight: \['400', '500', '600', '700'\]/
  );
  assert.match(layout, /variable: '--font-be-vietnam-pro'/);
  assert.match(layout, /className=\{`\$\{sans\.variable\} \$\{mono\.variable\}`\}/);
  assert.match(css, /--font-sans:\s*var\(--font-be-vietnam-pro\)/);
  assert.match(css, /--font-mono: var\(--font-jetbrains-mono\)/);
  assert.doesNotMatch(css, /fonts\.googleapis\.com|'Inter'/);
});

test('icons replace text: every sidebar and account destination has an icon', () => {
  const navs = [
    getNavigation(['order:view', 'shipment:receive_return', 'iam:shop_config'], 'OWNER'),
    getNavigation([], 'PLATFORM_ADMIN'),
    getNavigation(['order:view', 'shipment:track_exceptions', 'iam:manage_users']),
  ];
  for (const target of [...navs.flat(), ...getAccountTargets('OWNER')]) {
    assert.ok(target.icon, `${target.label} has an icon`);
  }
  assert.ok(navs.every((nav) => nav.length > 0));
});

test('plain table text wraps to two lines at most, with the full value as a tooltip', () => {
  assert.match(css, /\.clamp-2 \{[^}]*-webkit-line-clamp: 2;[^}]*\}/);
  const html = renderToStaticMarkup(
    <table>
      <tbody>
        {renderDataTableBody({
          data: [{ id: 'r1', note: 'Người nhận hẹn giao lại vào chiều nay' }],
          keyExtractor: (row: { id: string }) => row.id,
          displayedColumns: [{ id: 'note', header: 'Ghi chú', accessorKey: 'note' }],
          hasSelection: false,
        } as never)}
      </tbody>
    </table>
  );
  assert.match(
    html,
    /<span class="clamp-2" title="Người nhận hẹn giao lại vào chiều nay">Người nhận hẹn giao lại vào chiều nay<\/span>/
  );
});
