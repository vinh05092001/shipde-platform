import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

// FEAT-PRO-01 (event audit 08/12, P2): when the profile form rejects its input it marks the field
// aria-invalid, ties the message to it, announces it and focuses the first invalid field, without
// sending a request.
const ORIGIN = 'http://profile-field-errors.test';

// Next's router hooks read the browser address, so the real screen runs outside Next.
const navigationStub = `export const usePathname = () => window.location.pathname;
  export const useSearchParams = () => new URLSearchParams(window.location.search);
  export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`;

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { AuthProvider } from './src/context/AuthContext';
        import { ProfileSettingsTab } from './src/components/ProfileSettingsTab';
        const profile = {
          id: 'u1', email: 'a@example.invalid', full_name: 'Nguyễn Văn A', phone: '',
          role: 'OWNER', language: 'vi', timezone: 'Asia/Ho_Chi_Minh', notification_preferences: {},
        };
        const screens = {
          profile: () => <AuthProvider><ProfileSettingsTab initialProfile={profile} /></AuthProvider>,
        };
        const Screen = screens[new URLSearchParams(location.search).get('screen')];
        createRoot(document.getElementById('root')).render(<Screen />);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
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
            contents: navigationStub,
          }));
        },
      },
    ],
  });
  script = bundle.outputFiles[0].text;
});

const writes = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  writes.set(page, seen);
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('request', (r) => {
    if (r.method() !== 'GET') seen.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
});

async function open(page: Page, screen: string) {
  await page.goto(`${ORIGIN}/?screen=${screen}`);
  await page.addScriptTag({ content: script });
}

test('profile: an empty name is announced on the field and focused, and nothing is saved', async ({
  page,
}) => {
  await open(page, 'profile');
  const name = page.getByLabel(/Họ và tên/);
  await name.fill('   ');
  await page.getByLabel('Số điện thoại').fill('123');
  await page.getByRole('button', { name: /Lưu thay đổi/ }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Họ và tên không được để trống' })
  ).toBeVisible();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAccessibleDescription('Họ và tên không được để trống');
  await expect(name).toBeFocused();
  await expect(page.getByLabel('Số điện thoại')).toHaveAttribute('aria-invalid', 'true');
  expect(writes.get(page)).toEqual([]);
});

test('profile: saving a number with unsuccessful OTP delivery offers a retry', async ({ page }) => {
  const phone = '0912334455';
  await page.route(`${ORIGIN}/api/v1/me`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await route.fulfill({
      json: {
        data: {
          id: 'u1',
          phone,
          phone_verified: false,
          phone_verification_sent: false,
        },
      },
    });
  });
  await open(page, 'profile');
  await page.getByLabel('Số điện thoại').fill(phone);
  await page.getByLabel(/Mật khẩu hiện tại/).fill('current-password');
  await page.getByRole('button', { name: /Lưu thay đổi/ }).click();
  await expect(page.getByText(/Chưa gửi được mã OTP/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gửi lại mã' })).toBeVisible();
  expect(writes.get(page)).toEqual(['PATCH /api/v1/me']);
});

test('profile: a new phone number asks for the current password before anything is saved', async ({
  page,
}) => {
  // security-1208 review P1-2: a phone change needs re-authentication.
  await open(page, 'profile');
  await page.getByLabel('Số điện thoại').fill('0912334455');
  const password = page.getByLabel(/Mật khẩu hiện tại/);
  await expect(password).toBeVisible();
  await page.getByRole('button', { name: /Lưu thay đổi/ }).click();
  await expect(password).toHaveAttribute('aria-invalid', 'true');
  await expect(password).toHaveAccessibleDescription('Nhập mật khẩu hiện tại để đổi số điện thoại');
  await expect(password).toBeFocused();
  expect(writes.get(page)).toEqual([]);
});
