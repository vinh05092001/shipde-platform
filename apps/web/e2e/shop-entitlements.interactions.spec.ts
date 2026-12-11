import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';

// FEAT-ADM-04 AC7 + FEAT-ADM-06: the selected shop's capability catalog and resource limits,
// against stubbed API answers only.
const ORIGIN = 'http://shop-entitlements.test';
const SHOP = '00000000-1111-4222-8333-000000000001';
const BASE = `/api/v1/admin/shops/${SHOP}`;
const CAPS = [
  'CARRIER_PERFORMANCE_READ',
  'COD_BANK_RECONCILIATION',
  'AUTO_ROUTING',
  'BULK_IMPORT',
  'DATA_EXPORT',
  'CLAIMS',
] as const;
type Cap = (typeof CAPS)[number];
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

type State = {
  capability_id: Cap;
  enabled: boolean;
  default_enabled: boolean;
  source: 'default' | 'explicit';
  version: number;
  override: { enabled: boolean; effective_until: string | null; lapsed: boolean } | null;
};
const meta = { correlation_id: '00000000-0000-4000-8000-000000000000' };
const fresh = (id: Cap): State => ({
  capability_id: id,
  enabled: true,
  default_enabled: true,
  source: 'default',
  version: 0,
  override: null,
});

/** An in-memory shop: GET answers its state, PUT applies a command unless `put` answers first. */
function shop() {
  const caps = new Map<Cap, State>(CAPS.map((c) => [c, fresh(c)]));
  const limits = {
    version: 0,
    limits: {
      max_active_users: 5 as number | null,
      max_warehouses: null as number | null,
      max_branches: null as number | null,
      max_carrier_accounts: null as number | null,
    },
    usage: { max_active_users: 3, max_warehouses: 3, max_branches: 1, max_carrier_accounts: 0 },
  };
  const identity = { merchant_id: SHOP, shop_name: 'Cửa hàng An Nhiên' };
  const catalog = () => ({ data: { ...identity, capabilities: [...caps.values()] }, meta });
  const limitsBody = () => ({ data: { ...identity, ...limits }, meta });
  return { caps, limits, identity, catalog, limitsBody };
}

/** Mounts the page; `answer` may reply to any request first, otherwise the in-memory shop does. */
async function open(
  page: Page,
  s = shop(),
  answer?: (route: Route, path: string, method: string) => Promise<boolean> | boolean
) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  const calls: { method: string; path: string; body: unknown }[] = [];
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.startsWith(BASE)) {
      calls.push({ method: req.method(), path: path.slice(BASE.length), body: req.postDataJSON() });
      if (answer && (await answer(route, path.slice(BASE.length), req.method()))) return;
      if (path === `${BASE}/entitlements`) return route.fulfill({ json: s.catalog() });
      if (path === `${BASE}/limits` && req.method() === 'GET')
        return route.fulfill({ json: s.limitsBody() });
      if (path === `${BASE}/limits`) {
        const body = req.postDataJSON();
        s.limits.version++;
        s.limits.limits = body.limits;
        return route.fulfill({ json: s.limitsBody() });
      }
      const cap = path.split('/').pop() as Cap;
      const body = req.postDataJSON();
      const next: State = {
        ...s.caps.get(cap)!,
        enabled: body.enabled,
        source: 'explicit',
        version: s.caps.get(cap)!.version + 1,
        override: { enabled: body.enabled, effective_until: body.effective_until, lapsed: false },
      };
      s.caps.set(cap, next);
      return route.fulfill({ json: { data: { ...s.identity, capability: next }, meta } });
    }
    if (path === '/')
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
  return { calls, problems, s };
}

const alert = (page: Page) => page.locator('main > [role="alert"]');
const dialog = (page: Page) => page.getByRole('dialog');
const row = (page: Page, cap: Cap) => page.getByTestId(`capability-${cap}`);

async function decide(page: Page, cap: Cap, action: 'Khóa' | 'Mở', until?: string) {
  await row(page, cap).getByRole('button', { name: action }).click();
  await dialog(page).getByLabel('Lý do').selectOption('TRIAL');
  await dialog(page).getByLabel('Ghi chú').fill('Dùng thử 30 ngày');
  if (until) await dialog(page).getByLabel('Hết hạn (không bắt buộc)').fill(until);
  await dialog(page).getByRole('button', { name: action, exact: true }).click();
}

for (const width of [1440, 390])
  test(`every capability is listed and one is locked until an expiry at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const { calls, problems } = await open(page);
    await expect(page.getByRole('heading', { name: 'Quyền dùng', level: 1 })).toBeVisible();
    for (const cap of CAPS) await expect(row(page, cap)).toContainText('Đang mở');
    await expect(row(page, 'CLAIMS')).toContainText('Mặc định (mở)');
    await decide(page, 'CLAIMS', 'Khóa', '2099-01-31T09:30');
    await expect(page.getByRole('status')).toHaveText('Đã khóa: Gửi khiếu nại');
    await expect(dialog(page)).toBeHidden();
    await expect(row(page, 'CLAIMS')).toContainText('Đã khóa');
    await expect(row(page, 'CLAIMS')).toContainText(/Đặt riêng đến .*31\/01\/2099/);
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/entitlements/CLAIMS');
    expect(put.body).toEqual({
      enabled: false,
      expected_version: 0,
      reason: 'TRIAL',
      note: 'Dùng thử 30 ngày',
      effective_until: new Date('2099-01-31T09:30').toISOString(),
    });
    expect(await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(problems).toEqual([]);
  });

test('a decision without reason and note marks the fields and focuses the first', async ({
  page,
}) => {
  const { calls } = await open(page);
  await row(page, 'BULK_IMPORT').getByRole('button', { name: 'Khóa' }).click();
  await dialog(page).getByRole('button', { name: 'Khóa', exact: true }).click();
  const reason = dialog(page).getByLabel('Lý do');
  await expect(reason).toBeFocused();
  await expect(reason).toHaveAttribute('aria-invalid', 'true');
  await expect(reason).toHaveAttribute('aria-describedby', 'decision-reason-error');
  await expect(dialog(page).getByRole('alert')).toHaveText(['Chọn lý do.', 'Nhập ghi chú.']);
  await reason.selectOption('SHOP_REQUEST');
  await dialog(page).getByLabel('Ghi chú').fill('Shop yêu cầu tắt');
  await dialog(page).getByLabel('Hết hạn (không bắt buộc)').fill('2001-01-01T00:00');
  await dialog(page).getByRole('button', { name: 'Khóa', exact: true }).click();
  await expect(dialog(page).getByLabel('Hết hạn (không bắt buộc)')).toBeFocused();
  await expect(dialog(page).getByRole('alert')).toHaveText('Thời hạn phải ở tương lai.');
  await expect(reason).not.toHaveAttribute('aria-invalid', 'true');
  expect(calls.every((c) => c.method === 'GET')).toBe(true);
});

test('conflict and lost answers force a reload; a committed change then shows', async ({
  page,
}) => {
  const s = shop();
  let writes = 0;
  const { calls } = await open(page, s, (route, _path, method) => {
    if (method !== 'PUT') return false;
    writes++;
    if (writes === 1) {
      void route.fulfill({ status: 409, json: {} });
      return true;
    }
    if (writes === 2) {
      // The write commits on the server but the answer is lost.
      s.caps.set('DATA_EXPORT', {
        ...fresh('DATA_EXPORT'),
        enabled: false,
        source: 'explicit',
        version: 1,
        override: { enabled: false, effective_until: null, lapsed: false },
      });
      void route.abort();
      return true;
    }
    return false;
  });
  for (const result of ['Quyền vừa đổi', 'Chưa rõ kết quả']) {
    await decide(page, 'DATA_EXPORT', 'Khóa');
    await expect(alert(page)).toContainText(result);
    await expect(row(page, 'DATA_EXPORT')).toHaveCount(0);
    await page.getByRole('button', { name: 'Tải lại quyền', exact: true }).last().click();
  }
  await expect(row(page, 'DATA_EXPORT')).toContainText('Đã khóa');
  await expect(row(page, 'DATA_EXPORT')).toContainText('Đặt riêng, không thời hạn');
  await decide(page, 'DATA_EXPORT', 'Mở');
  await expect(page.getByRole('status')).toContainText('Đã mở');
  expect(
    calls
      .filter((c) => c.method === 'PUT')
      .map((c) => (c.body as { expected_version: number }).expected_version)
  ).toEqual([0, 0, 1]);
});

test('a 200 that does not carry the requested version is not reported as done', async ({
  page,
}) => {
  const s = shop();
  await open(page, s, (route, _path, method) => {
    if (method !== 'PUT') return false;
    void route.fulfill({
      json: { data: { ...s.identity, capability: fresh('AUTO_ROUTING') }, meta },
    });
    return true;
  });
  await decide(page, 'AUTO_ROUTING', 'Khóa');
  await expect(alert(page)).toContainText('Chưa rõ kết quả');
  await expect(page.getByRole('status')).toHaveCount(0);
});

test('limits show usage, warn below usage and save with reason and note', async ({ page }) => {
  const { calls } = await open(page);
  await expect(page.getByTestId('limit-max_active_users')).toContainText('đang dùng 3 / hạn mức 5');
  await expect(page.getByTestId('limit-max_warehouses')).toContainText(
    'đang dùng 3 / không giới hạn'
  );
  await page.getByLabel('Kho', { exact: true }).fill('2');
  await expect(page.getByTestId('limit-max_warehouses')).toContainText(
    'Thấp hơn mức đang dùng (3). Không xóa gì, chỉ chặn thêm mới.'
  );
  await page.getByLabel('Chi nhánh', { exact: true }).fill('abc');
  await page.getByRole('button', { name: 'Lưu hạn mức' }).click();
  await expect(page.getByLabel('Chi nhánh', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Chi nhánh', { exact: true })).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  await page.getByLabel('Chi nhánh', { exact: true }).fill('');
  await page.locator('#limits-reason').selectOption('PLATFORM_REVIEW');
  await page.locator('#limits-note').fill('Gói cơ bản');
  const form = page.getByRole('region', { name: 'Hạn mức tài nguyên' }).locator('form');
  const notice = form.locator('button[type="submit"] + [aria-live="polite"]');
  await expect(notice).toBeEmpty();
  await form.getByRole('button', { name: 'Lưu hạn mức' }).click();
  await expect(notice).toHaveText('Đã lưu hạn mức');
  await expect(page.getByText('Đã lưu hạn mức', { exact: true })).toHaveCount(1);
  await expect(page.getByTestId('limit-max_warehouses')).toContainText('đang dùng 3 / hạn mức 2');
  expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
    expected_version: 0,
    reason: 'PLATFORM_REVIEW',
    note: 'Gói cơ bản',
    limits: {
      max_active_users: 5,
      max_warehouses: 2,
      max_branches: null,
      max_carrier_accounts: null,
    },
  });
});

test('keeping the current state or pressing Escape closes the dialog without a write', async ({
  page,
}) => {
  const { calls } = await open(page);
  const lock = row(page, 'CLAIMS').getByRole('button', { name: 'Khóa' });
  await lock.click();
  await dialog(page).getByRole('button', { name: 'Giữ nguyên' }).click();
  await expect(dialog(page)).toBeHidden();
  await lock.click();
  await expect(dialog(page).getByLabel('Lý do')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  expect(calls.every((c) => c.method === 'GET')).toBe(true);
});

for (const [state, label] of [
  ['CLOSED', 'Đã đóng'],
  ['SUSPENDED', 'Tạm khóa'],
  ['RESTRICTED', 'Hạn chế'],
]) {
  test(`an inactive ${state} shop shows its lifecycle label and locks the controls`, async ({
    page,
  }) => {
    const s = shop();
    const { calls } = await open(page, s, async (route, path) => {
      if (path === '/lifecycle') {
        await route.fulfill({
          json: { data: { ...s.identity, state, version: 1, history: [] }, meta },
        });
      } else {
        await route.fulfill({ status: 403, json: { error: { code: 'SHOP_INACTIVE' } } });
      }
      return true;
    });
    await expect(alert(page)).toContainText(label);
    await expect(page.getByRole('button', { name: 'Tải lại quyền' })).toBeDisabled();
    await expect(row(page, 'CLAIMS')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Lưu hạn mức' })).toHaveCount(0);
    expect(calls.map(({ method, path }) => [method, path])).toEqual([
      ['GET', '/entitlements'],
      ['GET', '/lifecycle'],
    ]);
  });
}

const stepUp = (code: string) => ({ status: 403, json: { error: { code, message: 'x' } } });

for (const [label, path, code] of [
  ['capability change', '/entitlements/DATA_EXPORT', 'MFA_FRESH_AUTH_REQUIRED'],
  ['limits change', '/limits', 'MFA_FRESH_AUTH_REQUIRED'],
  ['capability change', '/entitlements/DATA_EXPORT', 'MFA_REQUIRED'],
] as const) {
  test(`L7 ${code} on a ${label} offers the shop-security sign-in and is not applied`, async ({
    page,
  }) => {
    const { calls, problems } = await open(page, shop(), (route, at, method) => {
      if (method !== 'PUT' || at !== path) return false;
      void route.fulfill(stepUp(code));
      return true;
    });
    if (path === '/limits') {
      await page.getByLabel('Kho', { exact: true }).fill('2');
      await page.locator('#limits-reason').selectOption('PLATFORM_REVIEW');
      await page.locator('#limits-note').fill('Gói cơ bản');
      await page.getByRole('button', { name: 'Lưu hạn mức' }).click();
    } else await decide(page, 'DATA_EXPORT', 'Khóa');
    await expect(alert(page)).toContainText(
      'Cần đăng nhập lại với xác thực hai yếu tố trước khi đổi quyền dùng hoặc hạn mức.'
    );
    // Refused, not applied: no success notice, no stale controls to act on, no reload loop.
    await expect(alert(page)).toContainText('Chưa có thay đổi nào được lưu.');
    await expect(page.getByRole('status')).toHaveCount(0);
    await expect(page.getByText('Đã lưu hạn mức', { exact: true })).toHaveCount(0);
    await expect(row(page, 'DATA_EXPORT')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Lưu hạn mức' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Tải lại quyền' })).toBeDisabled();
    // The emptied card says why instead of staying blank.
    await expect(page.getByTestId('capabilities-withheld')).toBeVisible();
    const signIn = alert(page).getByRole('link', {
      name: 'Đăng nhập lại với xác thực hai yếu tố',
    });
    await expect(signIn).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('platform-token');
    await signIn.click();
    await expect(page).toHaveURL(`${ORIGIN}/`);
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.path)).toEqual([path]);
    expect(problems).toEqual([]);
  });
}

test('L7 MFA_REQUIRED on the first read offers sign-in and shows no control', async ({ page }) => {
  const { calls } = await open(page, shop(), (route) => {
    void route.fulfill(stepUp('MFA_REQUIRED'));
    return true;
  });
  await expect(alert(page)).toContainText(
    'Cần đăng nhập lại với xác thực hai yếu tố trước khi xem quyền dùng.'
  );
  await expect(
    alert(page).getByRole('link', { name: 'Đăng nhập lại với xác thực hai yếu tố' })
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu hạn mức' })).toHaveCount(0);
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /entitlements']);
});

test('a forbidden read shows no control', async ({ page }) => {
  await open(page, shop(), (route) => {
    void route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } });
    return true;
  });
  await expect(alert(page)).toHaveText('Không có quyền quản lý.');
  await expect(page.getByRole('button', { name: 'Lưu hạn mức' })).toHaveCount(0);
});

test('an expired session signs out', async ({ page }) => {
  await open(page, shop(), (route) => {
    void route.fulfill({ status: 401, json: {} });
    return true;
  });
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByRole('alert')).toHaveText('Không có quyền quản lý.');
});

test('a failed read can recover and a replaced session clears the control', async ({ page }) => {
  let unavailable = true;
  await open(page, shop(), (route) => {
    if (!unavailable) return false;
    void route.fulfill({ status: 503, json: {} });
    return true;
  });
  await expect(alert(page)).toHaveText('Không tải được quyền.');
  unavailable = false;
  await page.getByRole('button', { name: 'Tải lại quyền', exact: true }).last().click();
  await expect(row(page, 'CLAIMS')).toBeVisible();
  await page.evaluate(() => {
    localStorage.removeItem('shipde_token');
    window.dispatchEvent(new Event('storage'));
  });
  await expect(row(page, 'CLAIMS')).toHaveCount(0);
});
