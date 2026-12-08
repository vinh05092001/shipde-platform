import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  deriveBreadcrumbs,
  getNavigation,
  resolveRolePermissions,
} from '../components/shell/navigation';
import { ShellNavigation, ShellBreadcrumbs, ShellSkeleton } from '../components/shell/AppShell';
import { CommandTargets } from '../components/shell/CommandPalette';

const roles = [
  {
    id: 'owner',
    code: 'OWNER',
    is_system: true,
    permissions: [{ code: 'iam:shop_config' }, { code: 'order:view_create' }],
  },
  {
    id: 'custom',
    code: null,
    is_system: false,
    permissions: [{ code: 'shipment:receive_return' }],
  },
];
assert.deepEqual(resolveRolePermissions({ role: 'OWNER', custom_role_id: 'custom' }, roles), [
  'shipment:receive_return',
]);
assert.deepEqual(resolveRolePermissions({ role: 'UNKNOWN' }, roles), []);
assert.deepEqual(resolveRolePermissions({ role: 'OWNER', custom_role_id: 'missing' }, roles), []);
const targets = getNavigation(['shipment:receive_return']);
assert(targets.some((t) => t.id === 'returns'));
const attachmentSettings = '/settings/attachments';
assert(targets.some(({ href }) => href === attachmentSettings));
assert(getNavigation(['iam:shop_config']).some(({ href }) => href === attachmentSettings));
assert(!getNavigation(['iam:shop_view']).some(({ href }) => href === attachmentSettings));
assert(!targets.some((t) => t.id === 'settings' || t.id === 'claims'));
assert.deepEqual(getNavigation([]), []);
assert.deepEqual(
  getNavigation([], 'PLATFORM_ADMIN').map((t) => t.href),
  ['/admin', '/admin/shops', '/admin/catalog', '/admin/jobs', '/admin/finance']
);
assert(
  !getNavigation(['iam:shop_config', 'audit:view'], 'OWNER').some(
    (t) => t.href === '/admin/finance'
  )
);
assert(!getNavigation(['iam:shop_config'], 'OWNER').some((t) => t.href === '/admin'));
const nav = renderToStaticMarkup(<ShellNavigation targets={targets} activeHref="/?view=returns" />);
assert(nav.includes('aria-current="page"'));
assert(!nav.includes('Cài Đặt'));
assert(
  renderToStaticMarkup(<ShellNavigation targets={[]} activeHref="/" />).includes(
    'Chưa có mục điều hướng'
  )
);
const crumbs = deriveBreadcrumbs('/settings/branches', '', getNavigation(['iam:shop_config']));
assert.deepEqual(
  crumbs.map((c) => c.label),
  ['Ship Dễ', 'Cấu hình', 'Chi nhánh']
);
assert.equal(deriveBreadcrumbs('/', 'view=returns', targets).at(-1)?.label, 'Quản lý nhập hoàn');
assert.equal(
  deriveBreadcrumbs('/settings/branches-old', '', targets).at(-1)?.label,
  'Trang hiện tại'
);
assert(renderToStaticMarkup(<ShellBreadcrumbs crumbs={crumbs} />).includes('aria-current="page"'));
const importsHref = '/settings/imports';
const importsLabel = 'Nhập dữ liệu';
const importTargets = getNavigation(['iam:shop_config']);
assert(
  importTargets.some(({ href }) => href === importsHref),
  'settings grants import navigation'
);
assert(!getNavigation(['iam:shop_view']).some(({ href }) => href === importsHref));
assert.deepEqual(
  deriveBreadcrumbs(importsHref, '', importTargets).map(({ label }) => label),
  ['Ship Dễ', 'Cấu hình', importsLabel]
);
const periodsHref = '/reconciliation/settlement-periods';
const periodsLabel = 'Đóng / mở kỳ đối soát';
const financeTargets = getNavigation(['reconciliation:run_review_audit']);
assert(
  financeTargets.some(({ href }) => href === periodsHref),
  'reconciliation:run_review_audit grants settlement-periods navigation'
);
assert(!financeTargets.some(({ href }) => href === '/reconciliation/periods'));
assert(!getNavigation(['reconciliation:view_audit']).some(({ href }) => href === periodsHref));
const periodsNav = renderToStaticMarkup(
  <ShellNavigation targets={financeTargets} activeHref={periodsHref} />
);
assert(periodsNav.includes(`href="${periodsHref}"`));
assert(periodsNav.includes('aria-current="page"'));
assert.deepEqual(
  deriveBreadcrumbs(periodsHref, '', financeTargets).map(({ label }) => label),
  ['Ship Dễ', 'Đối soát', periodsLabel]
);
assert(
  renderToStaticMarkup(
    <CommandTargets targets={financeTargets} query="ky doi soat" onSelect={() => {}} />
  ).includes(periodsLabel),
  'command palette finds settlement-periods target'
);
const palette = renderToStaticMarkup(
  <CommandTargets targets={targets} query="hoàn" onSelect={() => {}} />
);
assert(palette.includes('Quản lý nhập hoàn'));
assert(!palette.includes('Cài đặt'));
assert(
  renderToStaticMarkup(
    <CommandTargets
      targets={getNavigation(['order:view_create'])}
      query="don"
      onSelect={() => {}}
    />
  ).includes('Quản lý vận đơn'),
  'Vietnamese navigation search also matches unaccented đ'
);
assert.deepEqual(
  deriveBreadcrumbs('/settings/roles', '', getNavigation(['iam:manage_users'])).map((c) => c.label),
  ['Ship Dễ', 'Nhân sự & Phân quyền', 'Vai trò và quyền']
);
assert.deepEqual(
  deriveBreadcrumbs('/settings/branches/branch-id', '', getNavigation(['iam:shop_config'])).slice(
    -2
  ),
  [{ label: 'Chi nhánh', href: '/settings/branches' }, { label: 'Chi tiết' }]
);
assert.equal(
  deriveBreadcrumbs(
    '/',
    'section=integrations&view=settings',
    getNavigation(['iam:connect_observe_token'])
  ).at(-1)?.label,
  'Tài khoản hãng'
);
assert(
  renderToStaticMarkup(
    <CommandTargets targets={targets} query="không khớp" onSelect={() => {}} />
  ).includes('Không tìm thấy')
);
assert(
  renderToStaticMarkup(<CommandTargets targets={[]} query="" onSelect={() => {}} />).includes(
    'Chưa có mục điều hướng'
  )
);
assert(renderToStaticMarkup(<ShellSkeleton />).includes('aria-busy="true"'));
console.log(
  'PASS: TASK-AI-159 permission filtering, navigation, breadcrumbs, palette and loading/empty components'
);
