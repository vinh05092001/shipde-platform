import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-ORG-01 Slice B2: ShopSettingsPage runs in Chromium against stubbed
// GET/PATCH /api/v1/shops/profile responses, proving async prop-sync & WCAG 2.1 AA.
const ORIGIN = 'http://shop-settings.test';
const PROFILE_URL = `${ORIGIN}/api/v1/shops/profile`;

const INITIAL_PROFILE = {
  id: '11111111-2222-3333-4444-555555555555',
  name: 'Gumac Fashion Flagship',
  code: 'GUMAC_HCM',
  status: 'active',
  legal_name: 'Công ty Cổ phần Thời trang Gumac',
  tax_code: '0312345678',
  contact_email: 'support@gumac.vn',
  contact_phone: '0901234567',
  legal_address: '128 Nguyễn Trãi, P.3, Q.5, TP.HCM',
  billing_email: 'ketoan@gumac.vn',
  billing_address: '128 Nguyễn Trãi, P.3, Q.5, TP.HCM',
  bank_name: 'Vietcombank',
  bank_account_number: '0071001234567',
  bank_account_name: 'CTY CP GUMAC',
  bank_branch: 'Chi nhánh Nam Sài Gòn',
  timezone: 'Asia/Ho_Chi_Minh',
  currency: 'VND',
  default_fee_payer: 'SHOP' as const,
  default_weight_unit: 'g' as const,
  auto_routing_enabled: false,
  operating_notes: 'Giao hàng giờ hành chính',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { AuthProvider } from './src/context/AuthContext';
      import ShopSettingsPage from './src/app/settings/shop/page';
      window.mountShopSettings = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><main><ShopSettingsPage /></main></AuthProvider>);`,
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
      body: '<!doctype html><html lang="vi"><head><title>Hồ sơ Cửa hàng</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
});

test('hydrates async shop profile, edits and saves via PATCH, and passes axe WCAG 2.1 AA', async ({
  page,
}) => {
  let currentProfile = { ...INITIAL_PROFILE };
  const patchPayloads: Array<Record<string, unknown>> = [];

  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-shop-owner-token');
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

  await page.route(PROFILE_URL, async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: currentProfile }),
      });
      return;
    }
    if (method === 'PATCH') {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      patchPayloads.push(payload);
      currentProfile = {
        ...currentProfile,
        ...payload,
        updated_at: '2026-12-06T09:00:00.000Z',
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: currentProfile }),
      });
      return;
    }
    await route.continue();
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountShopSettings: () => void }).mountShopSettings();
  });

  await expect(page.getByTestId('shop-name-title')).toHaveText('Gumac Fashion Flagship');
  await expect(page.getByTestId('view-name')).toHaveText('Gumac Fashion Flagship');
  await expect(page.getByText('0312345678')).toBeVisible();
  await expect(page.getByText('Vietcombank')).toBeVisible();

  const viewAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(viewAxe.violations).toEqual([]);

  await page.getByTestId('edit-shop-button').click();
  const nameInput = page.getByTestId('input-name');
  await expect(nameInput).toHaveValue('Gumac Fashion Flagship');
  await nameInput.fill('Gumac Flagship HCM');
  await page.getByTestId('save-shop-button').click();

  await expect(page.getByTestId('shop-profile-success-banner')).toContainText(
    'Đã cập nhật hồ sơ shop thành công'
  );
  await expect(page.getByTestId('shop-name-title')).toHaveText('Gumac Flagship HCM');
  await expect(page.getByTestId('view-name')).toHaveText('Gumac Flagship HCM');
  expect(patchPayloads).toHaveLength(1);
  expect(patchPayloads[0]?.name).toBe('Gumac Flagship HCM');
});

test('renders 403 as a dedicated forbidden state without an empty form', async ({ page }) => {
  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-accountant-token');
  });
  await page.route(PROFILE_URL, (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: { code: 'FORBIDDEN', message: 'Forbidden' } }),
    })
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountShopSettings: () => void }).mountShopSettings();
  });

  await expect(page.getByTestId('shop-profile-forbidden-state')).toContainText(
    'Bạn không có quyền xem hồ sơ shop.'
  );
  await expect(page.getByRole('heading', { name: 'Hồ sơ shop', level: 1 })).toHaveCount(1);
  await expect(page.getByTestId('shop-profile-container')).toHaveCount(0);
  await expect(page.getByTestId('retry-error-button')).toHaveCount(0);
});

test('renders a server error banner and recovers on retry', async ({ page }) => {
  let attempts = 0;

  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-shop-owner-token');
  });

  await page.route(PROFILE_URL, async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'INTERNAL', message: 'Không thể tải hồ sơ shop' },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: INITIAL_PROFILE }),
    });
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountShopSettings: () => void }).mountShopSettings();
  });

  await expect(page.getByTestId('shop-profile-error-banner')).toContainText(
    'Không thể tải hồ sơ shop'
  );
  await page.getByTestId('retry-error-button').click();
  await expect(page.getByTestId('shop-name-title')).toHaveText('Gumac Fashion Flagship');
  await expect(page.getByTestId('shop-profile-error-banner')).toHaveCount(0);
});
