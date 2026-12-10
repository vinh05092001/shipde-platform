import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-RBAC-01 Slice B2: RolesSettingsPage runs in Chromium against stubbed
// GET /api/v1/permissions, GET/POST /api/v1/roles responses + WCAG 2.1 AA audit.
const ORIGIN = 'http://roles-settings.test';
const PERMS_URL = `${ORIGIN}/api/v1/permissions`;
const ROLES_URL = `${ORIGIN}/api/v1/roles`;

const PERMISSIONS = [
  {
    id: 'perm-1',
    code: 'shipment:receive_return',
    name: 'Nhận hàng hoàn',
    category: 'SHIPMENTS',
    description: 'Xác nhận nhận hàng hoàn về kho',
  },
  {
    id: 'perm-2',
    code: 'order:create_dispatch',
    name: 'Tạo đơn vận chuyển',
    category: 'ORDERS',
    description: 'Tạo vận đơn mới gửi sang hãng',
  },
];

const INITIAL_ROLES = [
  {
    id: 'role-owner',
    code: 'OWNER',
    name: 'Chủ Shop',
    description: 'Toàn quyền quản trị cửa hàng',
    is_system: true,
    permissions_count: 20,
    user_count: 1,
    permissions: PERMISSIONS,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'role-custom-1',
    code: null,
    name: 'Nhân viên kiểm hàng',
    description: 'Kiểm tra hàng hoàn',
    is_system: false,
    permissions_count: 1,
    user_count: 3,
    permissions: [PERMISSIONS[0]],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { AuthProvider } from './src/context/AuthContext';
      import RolesSettingsPage from './src/app/settings/roles/page';
      window.mountRolesSettings = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><main><RolesSettingsPage /></main></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    plugins: [
      {
        name: 'next-link-stub',
        setup(pluginBuild: {
          onResolve: (
            opts: { filter: RegExp },
            cb: () => { path: string; namespace: string }
          ) => void;
          onLoad: (
            opts: { filter: RegExp; namespace: string },
            cb: () => { contents: string; loader: string; resolveDir: string }
          ) => void;
        }) {
          pluginBuild.onResolve({ filter: /^next\/link$/ }, () => ({
            path: 'next/link',
            namespace: 'next-link-stub',
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: 'next-link-stub' }, () => ({
            contents: `import React from 'react';
              export default function Link({ href, children, ...props }) {
                return React.createElement('a', { href: typeof href === 'string' ? href : String(href), ...props }, children);
              }`,
            loader: 'jsx',
            resolveDir: resolve(process.cwd()),
          }));
        },
      },
    ],
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Quản lý Vai trò & Phân quyền</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
});

test('loads roles and permissions catalog, filters roles, and passes axe WCAG 2.1 AA', async ({
  page,
}) => {
  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-owner-token');
    window.localStorage.setItem(
      'shipde_user',
      JSON.stringify({
        id: 'user-owner-1',
        email: 'owner@gumac.vn',
        name: 'Owner Gumac',
        role: 'OWNER',
      })
    );
  });

  await page.route(PERMS_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          permissions: PERMISSIONS,
          categories: ['SHIPMENTS', 'ORDERS'],
        },
      }),
    });
  });

  await page.route(ROLES_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          roles: INITIAL_ROLES,
          can_manage_roles: true,
        },
      }),
    });
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountRolesSettings: () => void }).mountRolesSettings();
  });

  await expect(page.getByRole('heading', { name: 'Vai trò', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nhân viên kiểm hàng' })).toBeVisible();

  // Matrix: one column per role, rows grouped by feature, labelled read-only checkboxes.
  const matrix = page.getByTestId('role-permission-matrix');
  await expect(matrix.getByRole('columnheader', { name: 'Chủ Shop' })).toBeVisible();
  await expect(matrix.getByRole('columnheader', { name: 'Nhân viên kiểm hàng' })).toBeVisible();
  await expect(matrix.getByRole('columnheader', { name: 'Vận đơn · 1' })).toBeVisible();
  await expect(matrix.getByRole('columnheader', { name: 'Đơn hàng · 1' })).toBeVisible();
  await expect(matrix).not.toContainText(/SHIPMENTS|ORDERS/);
  await expect(
    matrix.getByRole('checkbox', { name: 'Chủ Shop: Tạo đơn vận chuyển' })
  ).toBeChecked();
  await expect(
    matrix.getByRole('checkbox', { name: 'Nhân viên kiểm hàng: Tạo đơn vận chuyển' })
  ).not.toBeChecked();
  await expect(
    matrix.getByRole('checkbox', { name: 'Nhân viên kiểm hàng: Nhận hàng hoàn' })
  ).toBeChecked();
  // Role header row stays pinned while the grid scrolls (no Tailwind here, so assert the class).
  await expect(matrix.getByRole('columnheader', { name: 'Chủ Shop' })).toHaveClass(
    /(^| )sticky( |$)/
  );

  // Delete confirm keeps focus inside, closes on Escape and returns focus to the trigger.
  const deleteButton = page.getByRole('button', { name: 'Xóa', exact: true });
  await deleteButton.click();
  const dialog = page.getByRole('dialog', { name: 'Xác Nhận Xóa Vai Trò Tùy Chỉnh' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(':focus')).toHaveCount(1);
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(deleteButton).toBeFocused();

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('surfaces server error banner and recovers on retry', async ({ page }) => {
  let attempts = 0;

  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-owner-token');
  });

  await page.route(PERMS_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          permissions: PERMISSIONS,
          categories: ['SHIPMENTS', 'ORDERS'],
        },
      }),
    });
  });

  await page.route(ROLES_URL, async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Không thể tải danh sách vai trò' },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          roles: INITIAL_ROLES,
          can_manage_roles: true,
        },
      }),
    });
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountRolesSettings: () => void }).mountRolesSettings();
  });

  await expect(page.getByText('Không thể tải danh sách vai trò')).toBeVisible();
  await page.getByRole('button', { name: /Thử lại/i }).click();
  await expect(page.getByRole('heading', { name: 'Nhân viên kiểm hàng' })).toBeVisible();
});
