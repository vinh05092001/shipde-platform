import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const origin = 'http://platform-settings.test';
const api = '/api/v1/admin/platform-settings';
const revision = '36add98b-608c-4212-844a-ccf27a09ba00';
let script: string;

test.beforeAll(async () => {
  const { build } = createRequire(resolve('package.json'))('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Settings from './src/app/admin/settings/page';
        createRoot(document.getElementById('root')).render(<Settings />);`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    plugins: [
      {
        name: 'auth',
        setup(stub: {
          onResolve: (options: object, fn: () => object) => void;
          onLoad: (options: object, fn: () => object) => void;
        }) {
          stub.onResolve({ filter: /^@\/context\/AuthContext$/ }, () => ({
            path: 'auth',
            namespace: 'test',
          }));
          stub.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            contents: `export const useAuth = () => globalThis.testAuth;`,
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: {
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(origin),
      'process.env.NODE_ENV': '"test"',
    },
  });
  script = bundle.outputFiles[0].text;
});

async function open(page: Page, admin = true) {
  await page.addInitScript((loggedIn) => {
    const token = loggedIn ? 'fixture-session' : null;
    if (token) localStorage.setItem('shipde_token', token);
    Object.assign(window, { testAuth: { token, user: token ? { role: 'PLATFORM_ADMIN' } : null } });
  }, admin);
  await page.route(origin + '/app.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: script })
  );
  await page.route(origin + '/admin/settings', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="root"></div><script src="/app.js"></script>',
    })
  );
  await page.goto(origin + '/admin/settings');
}

test('G3-06: masked credentials, replace/check/confirm clear and toggle', async ({ page }) => {
  const key = 'ghn_production';
  const initial = { key, revision, source: 'PLATFORM', primary_suffix: 'old1' };
  let cleared = false;
  await page.route(origin + api + '**', async (route) => {
    const r = route.request();
    if (r.method() === 'GET')
      return route.fulfill({
        json: {
          data: [
            initial,
            { key: 'ghn_otp_linking', revision: null, source: 'DEFAULT', enabled: false },
          ],
        },
      });
    if (r.url().endsWith('/check'))
      return route.fulfill({ json: { data: { result: 'VERIFIED' } } });
    const { value, revision: supplied } = r.postDataJSON();
    if (r.url().endsWith('/ghn_otp_linking')) {
      expect(supplied).toBeNull();
      expect(value).toBe(true);
      return route.fulfill({
        json: { data: { key: 'ghn_otp_linking', revision, source: 'PLATFORM', enabled: true } },
      });
    }
    expect(supplied).toBe(revision);
    if (value === null) {
      cleared = true;
      return route.fulfill({ json: { data: { key, revision, source: 'CLEARED' } } });
    }
    expect(value).toEqual({ primary: 'test-only-suffix', secondary: '42' });
    return route.fulfill({ json: { data: { ...initial, primary_suffix: 'ffix' } } });
  });
  await open(page);
  const gh = page.getByRole('region', { name: 'GHN · Chính thức' });
  await expect(gh).toContainText('Khóa hiện tại: ••••old1');
  await expect(gh.getByLabel('Token đối tác')).toHaveValue('');
  await gh.getByLabel('Token đối tác').fill('test-only-suffix');
  await gh.getByLabel('Mã cửa hàng đối tác').fill('42');
  await gh.getByRole('button', { name: 'Lưu khóa mới' }).click();
  await expect(gh).toContainText('Khóa hiện tại: ••••ffix');
  await expect(gh.getByLabel('Token đối tác')).toHaveValue('');
  await gh.getByRole('button', { name: 'Kiểm tra' }).click();
  await expect(gh).toContainText('Đã xác minh quyền truy cập');
  await gh.getByRole('button', { name: 'Xóa khóa' }).click();
  expect(cleared).toBe(false);
  await gh.getByRole('button', { name: 'Xác nhận xóa' }).click();
  await expect(gh).toContainText('Đã xóa khóa.');
  expect(cleared).toBe(true);
  const flag = page.getByRole('region', { name: 'Kết nối GHN bằng mã xác nhận' });
  await flag.getByRole('checkbox').click();
  await expect(flag.getByRole('checkbox')).toBeChecked();
});

test('G3-01/06: signed out sends no request', async ({ page }) => {
  let calls = 0;
  await page.route(origin + api, (route) => {
    calls++;
    return route.fulfill({
      status: 403,
      json: {
        code: 'MFA_FRESH_AUTH_REQUIRED',
        message: 'should not be reflected',
      },
    });
  });
  await open(page, false);
  await expect(page.getByRole('alert')).toContainText('Hãy đăng nhập');
  expect(calls).toBe(0);
});

test('G3-06: stale MFA shows safe copy without setting cards', async ({ page }) => {
  await page.route(origin + api, (route) =>
    route.fulfill({
      status: 403,
      json: {
        code: 'MFA_FRESH_AUTH_REQUIRED',
        message: 'should not be reflected',
      },
    })
  );
  await open(page);
  await expect(page.getByRole('alert')).toContainText('Hãy đăng nhập lại và xác thực hai yếu tố');
  await expect(page.getByRole('button', { name: 'Lưu khóa mới' })).toHaveCount(0);
  await expect(page.getByText('should not be reflected')).toHaveCount(0);
});
