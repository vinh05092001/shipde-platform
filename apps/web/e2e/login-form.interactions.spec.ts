import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';

// TASK-AI-271. The real LoginView inside the real AuthProvider and AppShell, styled by the real
// globals.css compiled through the app's Tailwind PostCSS plugin. The page HTML is server-rendered
// first and then hydrated, and the shell hydrates only after AuthProvider has restored the
// session, as a Suspense boundary does in the app. Stubbed transport only.
const ORIGIN = 'http://login.test';
const ICON_GAP_PX = 4;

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
  // The web font import is the only external request; the test runs offline.
  css = compiled.css.replace(/@import url\([^)]*\);/g, '');

  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React, { Suspense, lazy } from 'react';
        import { renderToString } from 'react-dom/server';
        import { hydrateRoot } from 'react-dom/client';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        import { LoginView } from './src/components/auth/LoginView';
        function Console() {
          const { isHydrating, isAuthenticated } = useAuth();
          if (isHydrating) return null;
          if (isAuthenticated) return <p data-testid="signed-in">Bàn điều khiển</p>;
          return <LoginView onSwitchToRegister={() => { window.switchedToRegister = true; }} />;
        }
        // The shell's code arrives after the root has hydrated and AuthProvider has restored.
        const LateShell = lazy(() => new Promise((done) => setTimeout(() => done({ default: AppShell }), 200)));
        const page = (Shell) => (
          <AuthProvider>
            <Suspense fallback={<p>fallback</p>}>
              <Shell defaultOpen><Console /></Shell>
            </Suspense>
          </AuthProvider>
        );
        const root = document.getElementById('root');
        root.innerHTML = renderToString(page(AppShell));
        window.recoverable = [];
        hydrateRoot(root, page(LateShell), {
          onRecoverableError: (error) => window.recoverable.push(String(error && error.message)),
        });`,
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
              export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`,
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

const problems = new WeakMap<Page, string[]>();

async function open(page: Page, session?: 'stored') {
  const seen: string[] = [];
  problems.set(page, seen);
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') seen.push(`console.error: ${message.text().slice(0, 400)}`);
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="vi"><head><style>${css}</style></head><body><div id="root"></div></body></html>`,
    })
  );
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: { role: 'OWNER' } } })
  );
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({
      json: { data: { roles: [{ id: 'r', code: 'OWNER', is_system: true, permissions: [] }] } },
    })
  );
  await page.goto(`${ORIGIN}/`);
  if (session === 'stored') {
    await page.evaluate(() => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
    });
  }
  await page.addScriptTag({ content: script });
}

test.afterEach(async ({ page }) => {
  expect(
    await page.evaluate(() => (window as unknown as { recoverable: string[] }).recoverable)
  ).toEqual([]);
  expect(problems.get(page)).toEqual([]);
});

/** The leading icon must end before the text starts; the trailing control must start after it. */
async function expectClearOfIcons(field: Locator) {
  const box = await field.evaluate((input) => {
    const wrap = input.parentElement!;
    const style = getComputedStyle(input);
    const rect = input.getBoundingClientRect();
    const lead = wrap.querySelector(':scope > svg')?.getBoundingClientRect();
    const trail = wrap.querySelector(':scope > button')?.getBoundingClientRect();
    return {
      textStart: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      textEnd: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
      leadEnd: lead ? lead.right : null,
      trailStart: trail ? trail.left : null,
    };
  });
  expect(box.leadEnd, 'leading icon').not.toBeNull();
  expect(box.textStart).toBeGreaterThanOrEqual(box.leadEnd! + ICON_GAP_PX);
  if (box.trailStart !== null)
    expect(box.textEnd).toBeLessThanOrEqual(box.trailStart - ICON_GAP_PX);
}

test('the hydrated login form keeps typed text clear of its icons in every input', async ({
  page,
}) => {
  await open(page);
  const account = page.getByPlaceholder('email@cuahang.vn hoặc 09xx.xxx.xxx');
  const password = page.locator('input[autocomplete="current-password"]');
  await account.fill('chu.shop@cuahang.vn');
  await password.fill('mat-khau-dai-123');
  await expectClearOfIcons(account);
  await expectClearOfIcons(password);

  await page.getByRole('button', { name: 'Hiện mật khẩu' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await expectClearOfIcons(password);
  await page.getByRole('button', { name: 'Ẩn mật khẩu' }).click();
  await expect(password).toHaveAttribute('type', 'password');

  const remember = page.getByRole('checkbox', { name: 'Ghi nhớ đăng nhập' });
  await remember.uncheck();
  await expect(remember).not.toBeChecked();

  await page.getByRole('button', { name: /Đăng nhập bằng mã OTP/ }).click();
  const otpAccount = page.getByPlaceholder('email@cuahang.vn hoặc 09xx.xxx.xxx');
  await expect(otpAccount).toHaveValue('chu.shop@cuahang.vn');
  await expectClearOfIcons(otpAccount);
  await page.getByRole('button', { name: 'Đăng nhập bằng mật khẩu' }).click();
  await expect(password).toBeVisible();

  await page.getByRole('button', { name: 'Đăng ký tài khoản mới' }).click();
  expect(
    await page.evaluate(
      () => (window as unknown as { switchedToRegister?: boolean }).switchedToRegister
    )
  ).toBe(true);
});

test('a stored session restores after hydration without a server/client mismatch', async ({
  page,
}) => {
  await open(page, 'stored');
  await expect(page.getByTestId('signed-in')).toBeVisible();
  await expect(page.getByPlaceholder('email@cuahang.vn hoặc 09xx.xxx.xxx')).toHaveCount(0);
});
