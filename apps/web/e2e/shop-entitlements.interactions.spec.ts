import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';

// FEAT-ADM-04 AC7: the selected shop's report access control, against stubbed API answers only.
const ORIGIN = 'http://shop-entitlements.test';
const SHOP = '00000000-1111-4222-8333-000000000001';
const API = `/api/v1/admin/shops/${SHOP}/entitlements/carrier-performance`;
let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/admin/shops/[id]/entitlements/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountAccess = (id) => {
          window.history.replaceState(null, '', '/admin/shops/' + id + '/entitlements');
          const params = Promise.resolve({ id });
          createRoot(document.getElementById('root')).render(
            <AuthProvider><React.Suspense fallback={null}><Page params={params} /></React.Suspense></AuthProvider>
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

type Answer = (route: Route) => Promise<void> | void;

function access(enabled: boolean, version: number) {
  return {
    data: {
      merchant_id: SHOP,
      shop_name: 'Cửa hàng An Nhiên',
      capability_id: 'CARRIER_PERFORMANCE_READ',
      enabled,
      version,
      source: version ? 'explicit' : 'default',
    },
    meta: { correlation_id: '00000000-0000-4000-8000-000000000000' },
  };
}

/** Mounts the page for SHOP; `answer` serves every entitlement request and `calls` records them. */
async function open(page: Page, answer: Answer) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  const calls: { method: string; body: unknown }[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === API) {
      const req = route.request();
      calls.push({ method: req.method(), body: req.postDataJSON() });
      return answer(route);
    }
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Quyền dùng</title></head><body><div id="root"></div></body></html>',
      });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_token', 'platform-token');
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'platform' }));
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'pa-1', full_name: 'Admin', role: 'PLATFORM_ADMIN' })
    );
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (id) => (window as unknown as { mountAccess: (id: string) => void }).mountAccess(id),
    SHOP
  );
  return { calls, problems };
}

const alert = (page: Page) => page.locator('main').getByRole('alert');
const dialog = (page: Page) => page.getByRole('dialog');

async function decide(page: Page, action: string) {
  await page.getByRole('button', { name: action, exact: true }).click();
  await expect(dialog(page)).toContainText('Cửa hàng An Nhiên');
  await dialog(page).getByLabel('Lý do').selectOption('SHOP_REQUEST');
  await dialog(page).getByRole('button', { name: action }).click();
}

for (const width of [1440, 390])
  test(`conflict and lost answers force a reload; a committed restore is shown at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    let version = 0;
    let enabled = true;
    let writes = 0;
    const { calls, problems } = await open(page, async (route) => {
      if (route.request().method() === 'PUT') {
        writes++;
        if (writes === 1) return route.fulfill({ status: 409, json: {} });
        version++;
        enabled = !enabled;
        if (writes === 2) return route.abort();
      }
      return route.fulfill({ json: access(enabled, version) });
    });
    await expect(page.getByRole('heading', { name: 'Quyền dùng', level: 1 })).toBeVisible();
    await expect(page.getByText('Đang mở')).toBeVisible();
    await expect(page.getByText('Mặc định')).toBeVisible();
    for (const result of ['Quyền vừa đổi', 'Chưa rõ kết quả']) {
      await decide(page, 'Khóa báo cáo');
      await expect(alert(page)).toContainText(result);
      await expect(page.getByRole('button', { name: 'Khóa báo cáo' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Tải lại quyền', exact: true }).last().click();
    }
    // The lost write had committed: the reload shows it, and only then is a new decision offered.
    await expect(page.getByText('Đã khóa', { exact: true })).toBeVisible();
    await expect(page.getByText('Đã đặt riêng')).toBeVisible();
    await decide(page, 'Mở báo cáo');
    await expect(page.getByRole('status')).toHaveText('Đã mở báo cáo');
    await expect(dialog(page)).toBeHidden();
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
      { enabled: false, expected_version: 0, reason: 'SHOP_REQUEST' },
      { enabled: false, expected_version: 0, reason: 'SHOP_REQUEST' },
      { enabled: true, expected_version: 1, reason: 'SHOP_REQUEST' },
    ]);
    expect(await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(problems).toEqual([]);
  });

test('a 200 that does not carry the requested version is not reported as done', async ({
  page,
}) => {
  await open(page, (route) => route.fulfill({ json: access(true, 0) }));
  await decide(page, 'Khóa báo cáo');
  await expect(alert(page)).toContainText('Chưa rõ kết quả');
  await expect(page.getByRole('status')).toHaveCount(0);
});

test('the refresh icon re-reads the shop access', async ({ page }) => {
  let enabled = true;
  const { calls } = await open(page, (route) =>
    route.fulfill({ json: access(enabled, enabled ? 0 : 3) })
  );
  await expect(page.getByText('Đang mở')).toBeVisible();
  enabled = false;
  await page.getByRole('button', { name: 'Tải lại quyền' }).click();
  await expect(page.getByText('Đã khóa', { exact: true })).toBeVisible();
  expect(calls.map((c) => c.method)).toEqual(['GET', 'GET']);
});

test('keeping the current state or pressing Escape closes the dialog without a write', async ({
  page,
}) => {
  const { calls } = await open(page, (route) => route.fulfill({ json: access(true, 0) }));
  const open1 = page.getByRole('button', { name: 'Khóa báo cáo', exact: true });
  await open1.click();
  const confirm = dialog(page).getByRole('button', { name: 'Khóa báo cáo' });
  await expect(confirm).toBeDisabled();
  await dialog(page).getByRole('button', { name: 'Giữ nguyên' }).click();
  await expect(dialog(page)).toBeHidden();
  await open1.click();
  await expect(dialog(page).getByLabel('Lý do')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  expect(calls.every((c) => c.method === 'GET')).toBe(true);
});

test('a refused or paused shop locks the control with its reason', async ({ page }) => {
  await open(page, (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'SHOP_INACTIVE' } } })
  );
  await expect(alert(page)).toHaveText('Cửa hàng đang tạm dừng.');
  await expect(page.getByRole('button', { name: 'Tải lại quyền' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Mở báo cáo' })).toHaveCount(0);
});

test('a forbidden read shows no control', async ({ page }) => {
  await open(page, (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
  );
  await expect(alert(page)).toHaveText('Không có quyền quản lý.');
  await expect(page.getByRole('button', { name: 'Khóa báo cáo' })).toHaveCount(0);
});

test('an expired session signs out', async ({ page }) => {
  await open(page, (route) => route.fulfill({ status: 401, json: {} }));
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByRole('alert')).toHaveText('Không có quyền quản lý.');
});

test('a failed read can recover and a replaced session clears the control', async ({ page }) => {
  let unavailable = true;
  await open(page, (route) =>
    unavailable
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: access(true, 0) })
  );
  await expect(alert(page)).toHaveText('Không tải được quyền.');
  unavailable = false;
  await page.getByRole('button', { name: 'Tải lại quyền', exact: true }).last().click();
  await expect(page.getByRole('button', { name: 'Khóa báo cáo' })).toBeVisible();
  await page.evaluate(() => {
    localStorage.removeItem('shipde_token');
    window.dispatchEvent(new Event('storage'));
  });
  await expect(page.getByRole('button', { name: 'Khóa báo cáo' })).toHaveCount(0);
});
