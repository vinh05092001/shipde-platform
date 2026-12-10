import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-RBAC-02 Slice B2 (BR-SCOPE-05): UserScopeCheckPage runs in Chromium against stubbed
// POST /api/v1/users/check-scope answers (no backend server or database required).
const ORIGIN = 'http://scope-check.test';
const ENDPOINT = `${ORIGIN}/api/v1/users/check-scope`;
const USER_ID = '00000000-0000-4000-8000-0000000000a1';
const SECRET = 'internal pg secret: users_scopes_idx_leak';

const json = (status: number, body: object, correlation: string) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import UserScopeCheckPage from './src/app/settings/users/check-scope/page';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountScopeCheck = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><UserScopeCheckPage /></AuthProvider>);`,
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
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Kiểm tra phạm vi</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Quản trị' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test('validates empty form, checks authorized scope with wildcard & explicit values, passes axe', async ({
  page,
}) => {
  const sent: unknown[] = [];
  await page.route(ENDPOINT, async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    sent.push(route.request().postDataJSON());
    await route.fulfill(
      json(
        200,
        {
          data: {
            authorized: true,
            user_id: USER_ID,
            role: 'OWNER',
            store_scopes: ['*'],
            warehouse_scopes: ['wh_hn_01'],
            carrier_account_scopes: ['ca_ghn_01'],
          },
          meta: { correlation_id: 'corr-scope-200' },
        },
        'corr-scope-200'
      )
    );
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() =>
    (window as unknown as { mountScopeCheck: () => void }).mountScopeCheck()
  );

  // Empty submit stays client-side
  await page.getByTestId('scope-check-submit').click();
  await expect(page.getByTestId('scope-check-form-error')).toBeVisible();
  expect(sent).toHaveLength(0);
  // Event audit 08/12: the first field is marked invalid, described by the message and focused.
  const store = page.getByLabel('Mã chi nhánh / cửa hàng');
  await expect(store).toHaveAttribute('aria-invalid', 'true');
  await expect(store).toHaveAccessibleDescription(/ít nhất một mã chi nhánh/);
  await expect(store).toBeFocused();

  // Fill warehouse & carrier and submit
  await page.getByLabel('Mã kho hàng').fill('wh_hn_01');
  await page.getByLabel('Mã tài khoản vận chuyển').fill('ca_ghn_01');
  await page.getByTestId('scope-check-submit').click();

  await expect(page.getByTestId('scope-check-result')).toContainText('Hợp lệ');
  await expect(page.getByTestId('scope-check-result')).toContainText('Chủ cửa hàng');
  await expect(page.getByText(USER_ID)).toBeHidden();
  await page.getByRole('button', { name: 'Chi tiết kỹ thuật' }).click();
  await expect(page.getByTestId('scope-check-user-id')).toBeVisible();
  await expect(page.getByTestId('scope-check-user-id')).toHaveText(USER_ID);
  await expect(
    page.getByTestId('scope-check-result').getByText('OWNER', { exact: true })
  ).toBeVisible();
  await expect(page.getByTestId('scope-check-stores')).toContainText('Toàn bộ (*)');
  await expect(page.getByTestId('scope-check-warehouses')).toContainText('wh_hn_01');
  await expect(page.getByTestId('scope-check-carriers')).toContainText('ca_ghn_01');
  await expect(page.getByTestId('scope-check-result')).toContainText('corr-scope-200');
  expect(sent).toEqual([{ warehouse_id: 'wh_hn_01', carrier_account_id: 'ca_ghn_01' }]);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('renders closed 403 and 401 states with correlation id and hides server messages', async ({
  page,
}) => {
  let call = 0;
  await page.route(ENDPOINT, async (route) => {
    call += 1;
    if (call === 1) {
      await route.fulfill(
        json(
          403,
          {
            error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
            meta: { correlation_id: 'corr-scope-403' },
          },
          'corr-scope-403'
        )
      );
      return;
    }
    await route.fulfill(
      json(
        401,
        {
          error: { code: 'UNAUTHENTICATED', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-scope-401' },
        },
        'corr-scope-401'
      )
    );
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() =>
    (window as unknown as { mountScopeCheck: () => void }).mountScopeCheck()
  );

  await page.getByLabel('Mã chi nhánh / cửa hàng').fill('store_hcm_02');
  await page.getByTestId('scope-check-submit').click();
  await expect(page.getByText('corr-scope-403')).toBeHidden();
  await page.getByRole('button', { name: 'Chi tiết kỹ thuật' }).click();
  await expect(page.getByTestId('scope-check-error-forbidden')).toContainText('corr-scope-403');
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByTestId('scope-check-submit').click();
  await expect(page.getByTestId('scope-check-signed-out')).toBeVisible();
});
