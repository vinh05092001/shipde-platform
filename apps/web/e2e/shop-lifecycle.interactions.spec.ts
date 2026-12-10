import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// FEAT-ADM-05 AC6/AC7: the admin lifecycle panel and the shop console banner, real React code in
// Chromium against stubbed API answers only (no app server or database).
const ORIGIN = 'http://shop-lifecycle.test';
const SHOP = '00000000-1111-4222-8333-000000000005';
const API = `/api/v1/admin/shops/${SHOP}/lifecycle`;
const NAME = 'Cửa hàng An Nhiên';
let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/admin/shops/[id]/lifecycle/page';
        import { AuthProvider } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        window.mountPanel = (id) => {
          window.history.replaceState(null, '', '/admin/shops/' + id + '/lifecycle');
          const params = Promise.resolve({ id });
          createRoot(document.getElementById('root')).render(
            <AuthProvider><React.Suspense fallback={null}><Page params={params} /></React.Suspense></AuthProvider>
          );
        };
        window.mountConsole = () => {
          window.history.replaceState(null, '', '/shipments');
          createRoot(document.getElementById('root')).render(
            <AuthProvider><AppShell defaultOpen><p>Vận đơn</p></AppShell></AuthProvider>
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

type History = {
  version: number;
  state: string;
  previous_state: string | null;
  reason: string | null;
  note: string | null;
  actor_id: string | null;
  changed_at: string;
};

function record(state: string, version: number, history: History[] = []) {
  return {
    data: { merchant_id: SHOP, shop_name: NAME, state, version, history },
    meta: { correlation_id: '00000000-0000-4000-8000-000000000000' },
  };
}

const refusal = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: 'internal detail', retryable: false },
    meta: { correlation_id: 'c' },
  },
});

async function boot(page: Page, user: object, merchant: object) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Trạng thái</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(
    ([u, m]) => {
      localStorage.setItem('shipde_token', 'session-token');
      localStorage.setItem('shipde_user', JSON.stringify(u));
      localStorage.setItem('shipde_merchant', JSON.stringify(m));
    },
    [user, merchant]
  );
  await page.addScriptTag({ content: script });
  return problems;
}

/** Mounts the admin panel; `answer` serves every lifecycle request, `calls` records them. */
async function openPanel(page: Page, answer: (route: Route) => unknown) {
  const calls: { method: string; body: unknown }[] = [];
  await page.route(`${ORIGIN}${API}`, (route) => {
    const req = route.request();
    calls.push({ method: req.method(), body: req.postDataJSON() });
    return answer(route) as Promise<void>;
  });
  const problems = await boot(
    page,
    { id: 'pa-1', full_name: 'Admin', role: 'PLATFORM_ADMIN' },
    { id: 'platform' }
  );
  await page.evaluate(
    (id) => (window as unknown as { mountPanel: (id: string) => void }).mountPanel(id),
    SHOP
  );
  return { calls, problems };
}

const submit = (page: Page) => page.getByRole('button', { name: 'Lưu trạng thái' });

test('AC-ADM-05-06 suspending needs a reason, a note and the typed shop name', async ({ page }) => {
  let current = record('ACTIVE', 0);
  const { calls, problems } = await openPanel(page, (route) => {
    if (route.request().method() === 'PUT') {
      current = record('SUSPENDED', 1, [
        {
          version: 1,
          state: 'SUSPENDED',
          previous_state: 'ACTIVE',
          reason: 'NON_PAYMENT',
          note: 'Quá hạn thanh toán tháng 11',
          actor_id: 'pa-1',
          changed_at: '2026-12-09T03:00:00.000Z',
        },
      ]);
    }
    return route.fulfill({ json: current });
  });

  const status = page.getByRole('region', { name: 'Trạng thái hiện tại' });
  await expect(status).toContainText(NAME);
  await expect(status.locator('[data-lifecycle="ACTIVE"]')).toHaveText('Hoạt động');
  await expect(page.getByRole('region', { name: 'Lịch sử trạng thái' })).toContainText(
    'Chưa có thay đổi nào.'
  );
  await expect(submit(page)).toBeDisabled();

  await page.getByLabel('Trạng thái mới').selectOption('SUSPENDED');
  // REOPEN is only offered for a move back to ACTIVE.
  await expect(page.getByLabel('Lý do').locator('option[value="REOPEN"]')).toHaveCount(0);
  await page.getByLabel('Lý do').selectOption('NON_PAYMENT');
  await page.getByLabel('Ghi chú').fill('  Quá hạn thanh toán tháng 11  ');
  await expect(submit(page)).toBeDisabled();
  const confirm = page.getByLabel(`Nhập tên cửa hàng “${NAME}” để xác nhận`);
  await confirm.fill('Cửa hàng khác');
  await expect(confirm).toHaveAttribute('aria-invalid', 'true');
  await expect(submit(page)).toBeDisabled();
  await confirm.fill(NAME.toUpperCase());
  await expect(submit(page)).toBeEnabled();
  await submit(page).click();

  await expect(page.getByRole('status').filter({ hasText: 'Đã chuyển sang' })).toHaveText(
    'Đã chuyển sang “Tạm khóa”.'
  );
  await expect(status.locator('[data-lifecycle="SUSPENDED"]')).toBeVisible();
  const history = page.getByRole('region', { name: 'Lịch sử trạng thái' });
  await expect(history).toContainText('Chưa thanh toán');
  await expect(history).toContainText('Quá hạn thanh toán tháng 11');
  expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  expect(calls[1].body).toEqual({
    state: 'SUSPENDED',
    expected_version: 0,
    reason: 'NON_PAYMENT',
    note: 'Quá hạn thanh toán tháng 11',
  });
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
  expect(problems).toEqual([]);
});

test('AC-ADM-05-06 restricting needs no typed name; conflict and unknown outcomes stay distinct', async ({
  page,
}) => {
  const answers = [
    { json: record('ACTIVE', 0) },
    refusal(409, 'VERSION_CONFLICT'),
    { json: record('ACTIVE', 1) },
    { status: 503, json: {} },
  ];
  const { calls } = await openPanel(page, (route) => route.fulfill(answers.shift()!));
  const pick = async () => {
    await page.getByLabel('Trạng thái mới').selectOption('RESTRICTED');
    await page.getByLabel('Lý do').selectOption('PLATFORM_REVIEW');
    await page.getByLabel('Ghi chú').fill('Rà soát đơn bất thường');
    await expect(page.getByLabel(/Nhập tên cửa hàng/)).toHaveCount(0);
    await submit(page).click();
  };

  await pick();
  await expect(page.getByRole('alert')).toHaveText(
    'Trạng thái vừa được đổi ở nơi khác. Tải lại rồi chọn lại.'
  );
  await expect(page.getByRole('form', { name: 'Đổi trạng thái' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Tải lại', exact: true }).click();
  await expect(page.getByText('Phiên bản 1')).toBeVisible();
  await pick();
  await expect(page.getByRole('alert')).toHaveText(
    'Chưa rõ kết quả. Tải lại để xem trạng thái hiện tại.'
  );
  expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT', 'GET', 'PUT']);
  expect(calls.at(-1)!.body).toMatchObject({ expected_version: 1 });
});

for (const [method, code] of [
  ['PUT', 'MFA_FRESH_AUTH_REQUIRED'],
  ['PUT', 'MFA_REQUIRED'],
  ['GET', 'MFA_REQUIRED'],
] as const) {
  test(`AC-ADM-05-11 ${code} on ${method} offers the shop-security sign-in and is not applied`, async ({
    page,
  }) => {
    const { calls, problems } = await openPanel(page, (route) =>
      route.fulfill(
        route.request().method() === method ? refusal(403, code) : { json: record('ACTIVE', 0) }
      )
    );
    if (method === 'PUT') {
      await page.getByLabel('Trạng thái mới').selectOption('SUSPENDED');
      await page.getByLabel('Lý do').selectOption('NON_PAYMENT');
      await page.getByLabel('Ghi chú').fill('Quá hạn thanh toán');
      await page.getByLabel(/Nhập tên cửa hàng/).fill(NAME);
      await submit(page).click();
    }
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(
      method === 'PUT'
        ? 'Cần đăng nhập lại với xác thực hai yếu tố trước khi đổi trạng thái cửa hàng.'
        : 'Cần đăng nhập lại với xác thực hai yếu tố trước khi xem trạng thái cửa hàng.'
    );
    // Refused, not applied: no success notice, no new state, no form to act on stale data.
    await expect(alert).toContainText('Chưa có thay đổi nào được lưu.');
    await expect(page.getByRole('status')).toHaveCount(0);
    await expect(page.locator('[data-lifecycle="SUSPENDED"]')).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Đổi trạng thái' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Tải lại trạng thái' })).toBeDisabled();
    const signIn = alert.getByRole('link', { name: 'Đăng nhập lại với xác thực hai yếu tố' });
    await expect(signIn).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('session-token');
    await signIn.click();
    await expect(page).toHaveURL(`${ORIGIN}/`);
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
    expect(calls.map((c) => c.method)).toEqual(method === 'GET' ? ['GET'] : ['GET', 'PUT']);
    expect(problems).toEqual([]);
  });
}

test('AC-ADM-05-06 a forbidden or missing shop locks the panel', async ({ page }) => {
  const { calls } = await openPanel(page, (route) => route.fulfill(refusal(403, 'FORBIDDEN')));
  await expect(page.getByRole('alert')).toHaveText('Không có quyền quản lý trạng thái cửa hàng.');
  await expect(page.getByRole('button', { name: 'Tải lại trạng thái' })).toBeDisabled();
  expect(calls).toHaveLength(1);
});

async function openConsole(page: Page, me: (route: Route) => unknown) {
  // Registered first: Playwright tries the most recently added route first.
  await page.route(`${ORIGIN}/api/**`, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(`${ORIGIN}/api/v1/me`, (route) => me(route) as Promise<void>);
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({
      json: { data: { roles: [{ id: 'r1', code: 'OWNER', is_system: true, permissions: [] }] } },
    })
  );
  const problems = await boot(
    page,
    { id: 'u1', full_name: 'Chủ shop', role: 'OWNER' },
    { id: SHOP, name: NAME }
  );
  await page.evaluate(() => (window as unknown as { mountConsole: () => void }).mountConsole());
  return problems;
}

const profile = (state: string) => ({
  json: {
    data: {
      id: 'u1',
      role: 'OWNER',
      merchant_id: SHOP,
      status: 'active',
      merchant: { id: SHOP, name: NAME, lifecycle_state: state },
    },
  },
});

for (const [state, title] of [
  ['RESTRICTED', 'Cửa hàng đang bị hạn chế'],
  ['SUSPENDED', 'Cửa hàng đang tạm khóa'],
  ['CLOSED', 'Cửa hàng đã đóng'],
] as const) {
  test(`AC-ADM-05-07 the console shows the ${state} banner from /me`, async ({ page }) => {
    const problems = await openConsole(page, (route) => route.fulfill(profile(state)));
    const banner = page.getByRole('status', { name: 'Trạng thái cửa hàng' });
    await expect(banner).toContainText(title);
    await expect(banner).toContainText('Liên hệ CSKH Ship Dễ');
    await expect(page.locator('#shell-content').getByText('Vận đơn')).toBeVisible();
    expect(problems).toEqual([]);
  });
}

test('AC-ADM-05-07 an ACTIVE shop has no banner; a closed-shop refusal shows the closed banner', async ({
  page,
}) => {
  await openConsole(page, (route) => route.fulfill(profile('ACTIVE')));
  await expect(page.locator('#shell-content').getByText('Vận đơn')).toBeVisible();
  await expect(page.getByRole('status', { name: 'Trạng thái cửa hàng' })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  const other = await page.context().newPage();
  await openConsole(other, (route) => route.fulfill(refusal(403, 'SHOP_CLOSED')));
  await expect(other.getByRole('status', { name: 'Trạng thái cửa hàng' })).toContainText(
    'Cửa hàng đã đóng'
  );
});
