import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// FEAT-ADM-06: the shop console hides entry points of disabled capabilities and shows the limit
// message on create buttons, from the `/me` answer only. Stubbed API answers, no app server.
const ORIGIN = 'http://shop-capabilities.test';
let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { AuthProvider } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        import { BranchManagementView } from './src/components/BranchManagementView';
        window.mountConsole = () => {
          window.history.replaceState(null, '', '/settings/branches');
          createRoot(document.getElementById('root')).render(
            <AuthProvider><AppShell defaultOpen><BranchManagementView canEdit branches={[]} /></AppShell></AuthProvider>
          );
        };`,
      loader: 'tsx',
      resolveDir: resolve(process.cwd()),
    },
    plugins: [
      {
        name: 'next-navigation-stub',
        setup(stub: {
          onResolve: (o: object, f: () => object) => void;
          onLoad: (o: object, f: () => object) => void;
        }) {
          stub.onResolve({ filter: /^next\/navigation$/ }, () => ({
            path: 'nav',
            namespace: 'stub',
          }));
          stub.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `export const usePathname = () => window.location.pathname;
            export const useSearchParams = () => new URLSearchParams(window.location.search);
            export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`,
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

const PERMISSIONS = [
  'order:view_create',
  'shipment:track_exceptions',
  'reconciliation:import_settlement_bank',
  'iam:shop_config',
];

async function open(page: Page, profile: Record<string, unknown>) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/me')
      return route.fulfill({
        json: {
          data: { role: 'OWNER', merchant_id: 'm1', status: 'active', ...profile },
          meta: { correlation_id: 'fixture' },
        },
      });
    if (path === '/api/v1/roles')
      return route.fulfill({
        json: {
          data: {
            roles: [
              {
                id: 'r1',
                code: 'OWNER',
                is_system: true,
                permissions: PERMISSIONS.map((code) => ({ code })),
              },
            ],
          },
        },
      });
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Chi nhánh</title></head><body><div id="root"></div></body></html>',
      });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Chủ shop' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountConsole: () => void }).mountConsole());
  return problems;
}

const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });

test('without capability data every entry point shows and creating is open', async ({ page }) => {
  const problems = await open(page, { capabilities: null, shop_limits: null });
  await expect(link(page, 'Nhập đơn từ Excel/CSV')).toBeVisible();
  await expect(link(page, 'Lịch sử xuất dữ liệu')).toHaveCount(1);
  await expect(link(page, 'Sao kê & đối soát ngân hàng')).toHaveCount(1);
  await expect(page.getByTestId('create-branch-button')).toBeEnabled();
  await expect(page.getByTestId('shop-limit-message')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('disabled capabilities hide their nav entries; a reached limit explains the create button', async ({
  page,
}) => {
  const problems = await open(page, {
    capabilities: {
      CARRIER_PERFORMANCE_READ: true,
      COD_BANK_RECONCILIATION: false,
      AUTO_ROUTING: true,
      BULK_IMPORT: false,
      DATA_EXPORT: false,
      CLAIMS: true,
    },
    shop_limits: { max_branches: { limit: 2, used: 2, reached: true } },
  });
  await expect(link(page, 'Ngoại lệ giao hàng')).toBeVisible();
  for (const name of [
    'Nhập đơn từ Excel/CSV',
    'Nhập dữ liệu',
    'Lịch sử xuất dữ liệu',
    'Sao kê & đối soát ngân hàng',
  ])
    await expect(link(page, name)).toHaveCount(0);
  await expect(link(page, 'Hiệu suất hãng vận chuyển')).toHaveCount(1);
  const create = page.getByTestId('create-branch-button');
  await expect(create).toBeDisabled();
  await expect(create).toHaveAttribute('aria-describedby', 'shop-limit-max_branches');
  await expect(page.getByTestId('shop-limit-message')).toHaveText(
    'Đã đạt hạn mức 2 chi nhánh. Liên hệ quản trị nền tảng để nâng hạn mức.'
  );
  expect(problems).toEqual([]);
});
