import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type Route, test } from '@playwright/test';

// FEAT-AUTH-04: serial interaction proof for the real ResetPasswordView inside AuthProvider,
// styled with compiled globals.css on a synthetic loopback origin. Stubbed transport only;
// signed token verification, hashing and session revocation remain covered by API tests.
test.describe.configure({ mode: 'serial' });

const ORIGIN = 'http://127.0.0.1:3099';
const VERIFY_PATH = '/auth/verify-reset-token';
const RESET_PATH = '/auth/reset-password';
const WCAG_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

const buildSyntheticToken = (tag: string) => ['synthetic', 'reset', tag, 'fixture'].join('-');
const buildSyntheticPassword = (tag: string) => `ResetPass!${tag}9`;

let script: string;
let css: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const fromTailwind = createRequire(require.resolve('@tailwindcss/postcss'));
  const postcss = fromTailwind('postcss');
  const tailwind = require('@tailwindcss/postcss');
  const source = resolve('src/app/globals.css');
  const compiled = await postcss([tailwind({ base: resolve('.') })]).process(
    readFileSync(source, 'utf8'),
    { from: source }
  );
  // Strip external font import so the stubbed suite stays strictly on loopback.
  css = compiled.css.replace(/@import url\([^)]*\);/g, '');

  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { AuthProvider } from './src/context/AuthContext';
        import { ResetPasswordView } from './src/components/auth/ResetPasswordView';
        import { ForgotPasswordView } from './src/components/auth/ForgotPasswordView';
        window.returnedToLogin = false;
        window.pushedPaths = [];
        createRoot(document.getElementById('root')).render(
          <AuthProvider>
            {window.location.pathname === '/forgot-password' ? (
              <ForgotPasswordView onBackToLogin={() => { window.returnedToLogin = true; }} />
            ) : (
              <ResetPasswordView onBackToLogin={() => { window.returnedToLogin = true; }} />
            )}
          </AuthProvider>
        );`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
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
              export const useRouter = () => ({
                push(p) { window.pushedPaths.push(p); },
                replace() {},
                prefetch() {},
              });`,
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(ORIGIN),
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

type GuardState = { list: string[]; allowed: number[] };
const guards = new WeakMap<Page, GuardState>();

function allowStatus(page: Page, ...statuses: number[]) {
  guards.get(page)!.allowed.push(...statuses);
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });

async function expectNoAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_AA_TAGS).analyze();
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.help}`
  );
  expect(summary, `${label} WCAG 2.1 A/AA violations:\n${summary.join('\n')}`).toEqual([]);
}

async function openResetPage(
  page: Page,
  token: string,
  handlers: {
    onVerify: (route: Route, body: Record<string, unknown>) => Promise<void>;
    onReset?: (route: Route, body: Record<string, unknown>) => Promise<void>;
    allowedStatuses?: number[];
  }
) {
  const state: GuardState = { list: [], allowed: [...(handlers.allowedStatuses ?? [])] };
  guards.set(page, state);

  page.on('pageerror', (error) => state.list.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      state.list.push(`console.error: ${message.text().slice(0, 300)}`);
    }
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) {
      state.list.push(`unexpected origin: ${new URL(request.url()).origin}`);
    }
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (response.status() >= 400 && !state.allowed.includes(response.status())) {
      state.list.push(`HTTP ${response.status()}: ${url.pathname}`);
    }
  });

  await page.route(`${ORIGIN}/reset-password*`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="vi"><head><title>Đặt Lại Mật Khẩu</title><style>${css}</style></head><body><div id="root"></div></body></html>`,
    })
  );

  await page.route(`${ORIGIN}${VERIFY_PATH}`, async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    await handlers.onVerify(route, body);
  });

  await page.route(`${ORIGIN}${RESET_PATH}`, async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (!handlers.onReset) {
      state.list.push('unexpected reset-password request');
      await json(route, 500, { error: { code: 'UNEXPECTED', message: 'Unexpected call' } });
      return;
    }
    await handlers.onReset(route, body);
  });

  await page.goto(`${ORIGIN}/reset-password?token=${encodeURIComponent(token)}`);
  await page.addScriptTag({ content: script });
}

test.afterEach(async ({ page }) => {
  expect(guards.get(page)?.list ?? []).toEqual([]);
});

test('valid synthetic token supports accessible labels, keyboard validation recovery, and reset success', async ({
  page,
}) => {
  const token = buildSyntheticToken('valid');
  const weakPassword = 'weakpassword';
  const strongPassword = buildSyntheticPassword('Alpha');
  let verifyCount = 0;
  let resetCalls = 0;

  await openResetPage(page, token, {
    onVerify: async (route, body) => {
      verifyCount += 1;
      expect(body.token === token).toBe(true);
      await json(route, 200, {
        data: { valid: true, identifier: 'u***@example.test', channel: 'email' },
      });
    },
    onReset: async (route, body) => {
      resetCalls += 1;
      expect(body.token === token).toBe(true);
      if (resetCalls === 1) {
        await json(route, 400, {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Dữ liệu không hợp lệ',
            fields: [
              {
                field: 'password',
                code: 'WEAK_PASSWORD',
                message: 'Mật khẩu phải chứa ít nhất 1 chữ hoa và 1 số',
              },
            ],
          },
        });
        return;
      }
      expect(body.password).toBe(strongPassword);
      expect(body.password_confirm).toBe(strongPassword);
      await json(route, 200, {
        data: {
          message:
            'Mật khẩu đã được đặt lại thành công. Tất cả phiên đăng nhập khác đã bị thu hồi.',
        },
      });
    },
  });

  const newPasswordInput = page.getByLabel('Mật khẩu mới', { exact: true });
  const confirmPasswordInput = page.getByLabel('Xác nhận mật khẩu', { exact: true });
  const toggleNewBtn = page.getByRole('button', { name: 'Hiện mật khẩu', exact: true });
  const toggleConfirmBtn = page.getByRole('button', {
    name: 'Hiện xác nhận mật khẩu',
    exact: true,
  });
  const submitButton = page.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true });

  await expect(newPasswordInput).toBeVisible();
  await expect(confirmPasswordInput).toBeVisible();
  await expect(submitButton).toBeDisabled();
  expect(verifyCount).toBe(1);
  // Token value must never render into the DOM.
  await expect(page.locator('body')).not.toContainText(token);
  await expectNoAxeViolations(page, 'valid-token-form');

  // Keyboard traversal across the valid-token form controls.
  await newPasswordInput.focus();
  await expect(newPasswordInput).toBeFocused();
  await page.keyboard.type(weakPassword);
  await page.keyboard.press('Tab');
  await expect(toggleNewBtn).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirmPasswordInput).toBeFocused();
  await page.keyboard.type(weakPassword);
  await page.keyboard.press('Tab');
  await expect(toggleConfirmBtn).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(submitButton).toBeFocused();
  await expect(submitButton).toBeEnabled();

  // First submit triggers server VALIDATION_ERROR; verify alert + aria-invalid/describedby.
  allowStatus(page, 400);
  await page.keyboard.press('Enter');
  const alert = page.locator('#reset-password-errors');
  await expect(alert).toBeVisible();
  await expect(alert).toHaveAttribute('role', 'alert');
  await expect(alert).toContainText('Mật khẩu phải chứa ít nhất 1 chữ hoa và 1 số');
  await expect(newPasswordInput).toHaveAttribute('aria-invalid', 'true');
  await expect(newPasswordInput).toHaveAttribute('aria-describedby', 'reset-password-errors');
  await expectNoAxeViolations(page, 'validation-error-state');

  // Typing a stronger password clears the error and keyboard Enter completes the reset.
  await newPasswordInput.fill(strongPassword);
  await expect(alert).toHaveCount(0);
  await expect(newPasswordInput).not.toHaveAttribute('aria-invalid', 'true');
  await confirmPasswordInput.fill(strongPassword);
  await confirmPasswordInput.press('Enter');

  const status = page.getByRole('status');
  await expect(status).toBeVisible();
  await expect(status).toContainText('Đặt lại mật khẩu thành công');
  await expect(newPasswordInput).toHaveCount(0);
  expect(resetCalls).toBe(2);
  await expect(page.locator('body')).not.toContainText(token);
  await expectNoAxeViolations(page, 'success-state');
});

test('expired server response on initial verification shows TOKEN_EXPIRED alert without form', async ({
  page,
}) => {
  const token = buildSyntheticToken('expired-verify');

  await openResetPage(page, token, {
    allowedStatuses: [400],
    onVerify: async (route, body) => {
      expect(body.token === token).toBe(true);
      await json(route, 400, {
        error: {
          code: 'TOKEN_EXPIRED',
          message: 'Liên kết đặt lại mật khẩu đã hết hạn (hiệu lực 1 giờ)',
        },
      });
    },
  });

  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Liên kết đã hết hạn');
  await expect(alert).toContainText('Liên kết đặt lại mật khẩu đã hết hạn');
  await expect(page.getByLabel('Mật khẩu mới', { exact: true })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(token);
  await expectNoAxeViolations(page, 'expired-verify-state');
});

test('expired server response on submit transitions from valid form to TOKEN_EXPIRED alert', async ({
  page,
}) => {
  const token = buildSyntheticToken('expired-submit');
  const strongPassword = buildSyntheticPassword('Bravo');

  await openResetPage(page, token, {
    allowedStatuses: [400],
    onVerify: async (route, body) => {
      expect(body.token === token).toBe(true);
      await json(route, 200, {
        data: { valid: true, identifier: 'u***@example.test', channel: 'email' },
      });
    },
    onReset: async (route, body) => {
      expect(body.token === token).toBe(true);
      await json(route, 400, {
        error: {
          code: 'TOKEN_EXPIRED',
          message: 'Liên kết đặt lại mật khẩu đã hết hạn (hiệu lực 1 giờ)',
        },
      });
    },
  });

  const newPasswordInput = page.getByLabel('Mật khẩu mới', { exact: true });
  const confirmPasswordInput = page.getByLabel('Xác nhận mật khẩu', { exact: true });
  await expect(newPasswordInput).toBeVisible();

  await newPasswordInput.fill(strongPassword);
  await confirmPasswordInput.fill(strongPassword);
  await confirmPasswordInput.press('Enter');

  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Liên kết đã hết hạn');
  await expect(newPasswordInput).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(token);
  await expectNoAxeViolations(page, 'expired-submit-state');
});

test('recovery request on mobile keeps the neutral success and signed-out navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: unknown[] = [];
  await page.route(`${ORIGIN}/forgot-password`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="vi"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Quên mật khẩu</title><style>${css}</style></head><body><div id="root"></div></body></html>`,
    })
  );
  await page.route(`${ORIGIN}/auth/forgot-password`, async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, 200, { data: { channel: 'email' } });
  });
  await page.goto(`${ORIGIN}/forgot-password`);
  await page.addScriptTag({ content: script });

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: 'Quên mật khẩu' })).toBeVisible();
  await expect(main.getByRole('heading', { level: 1 })).toHaveCount(1);
  const identifier = main.getByRole('textbox', { name: 'Email hoặc SĐT' });
  const submit = main.getByRole('button', { name: 'Gửi liên kết', exact: true });
  await submit.press('Enter');
  await expect(identifier).toBeFocused();
  await expect(identifier).toHaveAttribute('aria-invalid', 'true');
  expect(requests).toEqual([]);

  await identifier.fill('account@example.test');
  await submit.press('Enter');
  await expect(main.getByRole('heading', { level: 1, name: 'Đã gửi liên kết' })).toBeVisible();
  await expect(main.getByRole('status')).toContainText(
    'Nếu tài khoản tồn tại, liên kết đã gửi qua email.'
  );
  expect(requests).toEqual([{ identifier: 'account@example.test' }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expectNoAxeViolations(page, 'forgot-password success');
  await main.getByRole('button', { name: 'Quay lại đăng nhập', exact: true }).press('Enter');
  expect(
    await page.evaluate(() => (window as unknown as { returnedToLogin: boolean }).returnedToLogin)
  ).toBe(true);
});
