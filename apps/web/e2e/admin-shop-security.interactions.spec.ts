import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';

// FEAT-ADM-07 AC6: the shop security page, against stubbed API answers only.
const ORIGIN = 'http://shop-security.test';
const SHOP = '00000000-1111-4222-8333-000000000007';
const OWNER = '00000000-1111-4222-8333-0000000000a1';
const STAFF = '00000000-1111-4222-8333-0000000000a2';
const BASE = `/api/v1/admin/shops/${SHOP}`;
let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/admin/shops/[id]/security/page';
        import List from './src/app/admin/shops/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountList = () => createRoot(document.getElementById('root')).render(
          <AuthProvider><List /></AuthProvider>
        );
        window.mountSecurity = (id) => {
          window.history.replaceState(null, '', '/admin/shops/' + id + '/security');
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

type State = { flag: boolean; version: number; sessions: number; mfa: boolean };

function body(s: State, outcome?: Record<string, number | boolean>) {
  return {
    data: {
      merchant_id: SHOP,
      shop_name: 'Cửa hàng An Nhiên',
      require_mfa_all_staff: s.flag,
      version: s.version,
      users_truncated: false,
      users: [
        {
          user_id: OWNER,
          full_name: 'Chủ An Nhiên',
          role: 'OWNER',
          status: 'active',
          mfa_active: s.mfa,
          mfa_enrollment_required: !s.mfa,
          active_sessions: s.sessions,
        },
        {
          user_id: STAFF,
          full_name: 'Nhân viên Bình',
          role: 'OPS_CSKH',
          status: 'active',
          mfa_active: false,
          mfa_enrollment_required: false,
          active_sessions: 1,
        },
      ],
      ...(outcome && { outcome }),
    },
    meta: { correlation_id: '00000000-0000-4000-8000-000000000000' },
  };
}

type Call = { method: string; path: string; body: unknown };

async function boot(
  page: Page,
  answer: (route: Route, call: Call) => Promise<void> | void,
  role: 'PLATFORM_ADMIN' | 'OWNER',
  path = '/'
) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  const calls: Call[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith(BASE)) {
      const req = route.request();
      const call = {
        method: req.method(),
        path: url.pathname.slice(BASE.length),
        body: req.postDataJSON(),
      };
      calls.push(call);
      return answer(route, call);
    }
    if (url.pathname === new URL(path, ORIGIN).pathname)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Bảo mật</title></head><body><div id="root"></div></body></html>',
      });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(new URL(path, ORIGIN).href);
  await page.evaluate(
    ({ role, shop }) => {
      localStorage.setItem('shipde_token', 'session-token');
      localStorage.setItem(
        'shipde_merchant',
        JSON.stringify({ id: role === 'OWNER' ? shop : 'platform' })
      );
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'operator', full_name: 'Operator', role })
      );
    },
    { role, shop: SHOP }
  );
  await page.addScriptTag({ content: script });
  return { calls, problems };
}

async function open(
  page: Page,
  answer: (route: Route, call: Call) => Promise<void> | void,
  role: 'PLATFORM_ADMIN' | 'OWNER' = 'PLATFORM_ADMIN'
) {
  const result = await boot(page, answer, role);
  await page.evaluate(
    (id) => (window as unknown as { mountSecurity: (id: string) => void }).mountSecurity(id),
    SHOP
  );
  return result;
}

const dialog = (page: Page) => page.getByRole('dialog');
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

test('a shared shop search opens with a security link for the matching shop', async ({ page }) => {
  const query = 'An Nhiên';
  const { problems } = await boot(
    page,
    () => {
      throw new Error('Unexpected security request');
    },
    'PLATFORM_ADMIN',
    '/admin/shops?' + new URLSearchParams({ search: query })
  );
  const searches: (string | null)[] = [];
  await page.route('**/api/admin/shops?*', (route) => {
    searches.push(new URL(route.request().url()).searchParams.get('search'));
    return route.fulfill({
      json: {
        data: {
          total: 1,
          shops: [
            {
              id: SHOP,
              name: 'Cửa hàng An Nhiên',
              code: 'AN',
              status: 'active',
              created_at: '2026-12-01',
            },
          ],
        },
      },
    });
  });
  await page.evaluate(() => (window as unknown as { mountList(): void }).mountList());
  await expect(page.getByRole('searchbox', { name: 'Tìm cửa hàng' })).toHaveValue(query);
  const row = page.getByRole('row').filter({ hasText: 'Cửa hàng An Nhiên' });
  await row.getByRole('button', { name: 'Thao tác với Cửa hàng An Nhiên' }).click();
  await expect(page.getByRole('menuitem', { name: 'Bảo mật' })).toHaveAttribute(
    'href',
    `/admin/shops/${SHOP}/security`
  );
  expect(searches).toEqual([query]);
  expect(problems).toEqual([]);
});

/** A stateful stub of the four endpoints. */
function server(state: State) {
  return (route: Route, call: Call) => {
    if (call.method === 'GET') return route.fulfill({ json: body(state) });
    const b = call.body as { expected_version: number; require_mfa_all_staff?: boolean };
    if (b.expected_version !== state.version)
      return route.fulfill({ status: 409, json: { error: { code: 'VERSION_CONFLICT' } } });
    state.version++;
    if (call.path === '/security') {
      state.flag = b.require_mfa_all_staff === true;
      return route.fulfill({ json: body(state, { changed: true }) });
    }
    const revoked = state.sessions;
    state.sessions = 0;
    if (call.path.endsWith('/mfa-reset')) state.mfa = false;
    return route.fulfill({ json: body(state, { revoked_sessions_count: revoked }) });
  };
}

for (const width of [1440, 390])
  test(`shop sign-out needs a reason and the typed word at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const state = { flag: false, version: 2, sessions: 3, mfa: true };
    const { calls, problems } = await open(page, server(state));
    await expect(page.getByRole('heading', { name: 'Bảo mật cửa hàng', level: 1 })).toBeVisible();
    await expect(page.getByTestId('mfa-flag')).toContainText('Đang tắt');
    await page.getByRole('button', { name: 'Đăng xuất tất cả' }).click();
    const confirm = dialog(page).getByRole('button', { name: 'Xác nhận' });
    await expect(confirm).toBeDisabled();
    await dialog(page).getByLabel('Lý do').selectOption('SECURITY_INCIDENT');
    await expect(confirm).toBeDisabled();
    await dialog(page)
      .getByLabel(/để xác nhận/)
      .fill('dang xuat');
    await expect(confirm).toBeDisabled();
    await dialog(page)
      .getByLabel(/để xác nhận/)
      .fill('DANG XUAT');
    await dialog(page).getByLabel('Ghi chú (không bắt buộc)').fill('  Ticket 42 ');
    await confirm.click();
    await expect(page.getByRole('status')).toHaveText('Đã đăng xuất 3 phiên.');
    await expect(dialog(page)).toBeHidden();
    expect(writes(calls)).toEqual([
      {
        method: 'POST',
        path: '/sessions/revoke',
        body: { expected_version: 2, reason: 'SECURITY_INCIDENT', note: 'Ticket 42' },
      },
    ]);
    expect(await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(problems).toEqual([]);
  });

test('one user sign-out and owner MFA reset send the user and the next version', async ({
  page,
}) => {
  const state = { flag: false, version: 0, sessions: 2, mfa: true };
  const { calls } = await open(page, server(state));
  await page.getByRole('button', { name: 'Đăng xuất Nhân viên Bình' }).click();
  await expect(dialog(page)).toContainText('Nhân viên Bình');
  await dialog(page).getByLabel('Lý do').selectOption('SHOP_REQUEST');
  await dialog(page)
    .getByLabel(/để xác nhận/)
    .fill('DANG XUAT');
  await dialog(page).getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.getByRole('status')).toHaveText('Đã đăng xuất 2 phiên.');

  await page.getByRole('button', { name: 'Đặt lại MFA của Chủ An Nhiên' }).click();
  await dialog(page).getByLabel('Lý do').selectOption('ACCOUNT_RECOVERY');
  // The sign-out word does not confirm an MFA reset.
  await dialog(page)
    .getByLabel(/để xác nhận/)
    .fill('DANG XUAT');
  await expect(dialog(page).getByRole('button', { name: 'Xác nhận' })).toBeDisabled();
  await dialog(page)
    .getByLabel(/để xác nhận/)
    .fill('DAT LAI MFA');
  await dialog(page).getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.getByRole('status')).toContainText('Đã đặt lại MFA');
  await expect(page.getByTestId(`security-user-${OWNER}`)).toContainText('Chờ thiết lập lại');
  expect(writes(calls)).toEqual([
    {
      method: 'POST',
      path: '/sessions/revoke',
      body: { expected_version: 0, reason: 'SHOP_REQUEST', user_id: STAFF },
    },
    {
      method: 'POST',
      path: `/users/${OWNER}/mfa-reset`,
      body: { expected_version: 1, reason: 'ACCOUNT_RECOVERY' },
    },
  ]);
});

test('require MFA for all staff needs a reason but no typed word', async ({ page }) => {
  const state = { flag: false, version: 4, sessions: 0, mfa: true };
  const { calls } = await open(page, server(state));
  await page.getByRole('button', { name: 'Bật bắt buộc' }).click();
  await expect(dialog(page).getByLabel(/để xác nhận/)).toHaveCount(0);
  await dialog(page).getByLabel('Lý do').selectOption('PLATFORM_REVIEW');
  await dialog(page).getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.getByRole('status')).toHaveText('Đã bắt buộc MFA cho mọi nhân viên.');
  await expect(page.getByTestId('mfa-flag')).toHaveText('Đang bật');
  expect(writes(calls)).toEqual([
    {
      method: 'PUT',
      path: '/security',
      body: { expected_version: 4, reason: 'PLATFORM_REVIEW', require_mfa_all_staff: true },
    },
  ]);
});

test('a conflict or a lost answer drops the state and offers a reload', async ({ page }) => {
  const state = { flag: false, version: 1, sessions: 1, mfa: true };
  let mode: 'conflict' | 'abort' | 'ok' = 'conflict';
  await open(page, (route, call) => {
    if (call.method !== 'GET' && mode === 'conflict')
      return route.fulfill({ status: 409, json: { error: { code: 'VERSION_CONFLICT' } } });
    if (call.method !== 'GET' && mode === 'abort') return route.abort();
    return route.fulfill({ json: body(state) });
  });
  for (const [next, text] of [
    ['abort', 'Cài đặt vừa đổi'],
    ['ok', 'Chưa rõ kết quả'],
  ] as const) {
    await page.getByRole('button', { name: 'Bật bắt buộc' }).click();
    await dialog(page).getByLabel('Lý do').selectOption('SHOP_REQUEST');
    await dialog(page).getByRole('button', { name: 'Xác nhận' }).click();
    await expect(page.getByTestId('security-failure')).toContainText(text);
    await expect(page.getByRole('button', { name: 'Bật bắt buộc' })).toHaveCount(0);
    mode = next;
    await page.getByTestId('security-failure').getByRole('button', { name: 'Tải lại' }).click();
  }
  await expect(page.getByRole('button', { name: 'Bật bắt buộc' })).toBeVisible();
});

test('a 200 without the next version is not reported as done', async ({ page }) => {
  await open(page, (route) =>
    route.fulfill({ json: body({ flag: false, version: 0, sessions: 1, mfa: true }) })
  );
  await page.getByRole('button', { name: 'Đăng xuất tất cả' }).click();
  await dialog(page).getByLabel('Lý do').selectOption('SHOP_REQUEST');
  await dialog(page)
    .getByLabel(/để xác nhận/)
    .fill('DANG XUAT');
  await dialog(page).getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.getByTestId('security-failure')).toContainText('Chưa rõ kết quả');
  await expect(page.getByRole('status')).toHaveCount(0);
});

for (const [method, code] of [
  ['GET', 'MFA_REQUIRED'],
  ['PUT', 'MFA_FRESH_AUTH_REQUIRED'],
] as const) {
  test(`${code} on ${method} offers sign-in and does not repeat the request`, async ({ page }) => {
    const { calls } = await open(page, (route, call) =>
      call.method === method
        ? route.fulfill({ status: 403, json: { error: { code } } })
        : route.fulfill({ json: body({ flag: false, version: 0, sessions: 1, mfa: true }) })
    );
    if (method === 'PUT') {
      await page.getByRole('button', { name: 'Bật bắt buộc' }).click();
      await dialog(page).getByLabel('Lý do').selectOption('SHOP_REQUEST');
      await dialog(page).getByRole('button', { name: 'Xác nhận' }).click();
    }
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('xác thực hai yếu tố');
    await expect(page.getByRole('button', { name: 'Đăng xuất tất cả' })).toHaveCount(0);
    const signIn = alert.getByRole('link', { name: 'Đăng nhập lại với xác thực hai yếu tố' });
    await expect(signIn).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('session-token');
    await signIn.click();
    await expect(page).toHaveURL(`${ORIGIN}/`);
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
    expect(calls.map((call) => call.method)).toEqual(method === 'GET' ? ['GET'] : ['GET', 'PUT']);
  });
}

test('Escape and Cancel close the dialog without a write', async ({ page }) => {
  const { calls } = await open(page, server({ flag: false, version: 0, sessions: 1, mfa: true }));
  await page.getByRole('button', { name: 'Đăng xuất tất cả' }).click();
  await dialog(page).getByRole('button', { name: 'Hủy' }).click();
  await expect(dialog(page)).toBeHidden();
  await page.getByRole('button', { name: 'Đặt lại MFA của Chủ An Nhiên' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  expect(writes(calls)).toEqual([]);
});

test('a shop owner is refused access before any shop security request', async ({ page }) => {
  const { calls } = await open(
    page,
    server({ flag: false, version: 0, sessions: 1, mfa: true }),
    'OWNER'
  );
  await expect(page.getByRole('alert')).toHaveText('Không có quyền thao tác bảo mật.');
  await expect(page.getByRole('button')).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('an expired admin session signs out', async ({ page }) => {
  await open(page, (route) => route.fulfill({ status: 401, json: {} }));
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByRole('alert')).toHaveText('Không có quyền thao tác bảo mật.');
});
