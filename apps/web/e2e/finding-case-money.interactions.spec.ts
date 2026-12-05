import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-CAS-02 Slice B: the real case screen (inside the real AppShell), AuthProvider and the
// money form run in Chromium; only HTTP answers are stubbed through page.route.
const ORIGIN = 'http://finding-case-money.test';
const FINDING = '11111111-1111-4111-8111-111111111111';
const CASE_URL = `${ORIGIN}/api/v1/findings/${FINDING}/case`;
const MONEY_URL = `${CASE_URL}/money`;
const SECRET = 'internal detail: relation finding_cases on db-host-7';

const theCase = (levels: Record<string, unknown> = {}, correlation = 'corr-read') => ({
  status: 200,
  json: {
    data: {
      id: '22222222-2222-4222-8222-222222222222',
      finding_id: FINDING,
      status: 'SUSPECTED',
      suspected_vnd: 1250000,
      verified_vnd: null,
      accepted_vnd: 300000,
      received_vnd: null,
      opened_by: '33333333-3333-4333-8333-333333333333',
      opened_at: '2026-12-04T03:15:00.000Z',
      finding: {
        type: 'D1_WEIGHT',
        status: 'OPEN',
        tracking_code: 'GHN123456',
        shipment_id: '44444444-4444-4444-8444-444444444444',
      },
      ...levels,
    },
    meta: { correlation_id: correlation },
  },
});
const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    meta: { correlation_id: `corr-${code}` },
  },
});

let script: string;
const problems = new WeakMap<Page, string[]>();

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { FindingCaseScreen } from './src/features/finding-cases/FindingCaseScreen';
      import { AuthProvider } from './src/context/AuthContext';
      import { AppShell } from './src/components/shell/AppShell';
      window.history.replaceState(null, '', '/reconciliation/findings/${FINDING}');
      createRoot(document.getElementById('root')).render(<AuthProvider><AppShell defaultOpen>
        <FindingCaseScreen findingId="${FINDING}" /></AppShell></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    plugins: [
      {
        // Next's router hooks read the browser address, so the real AppShell runs outside Next.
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
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  page.on('pageerror', (e) => list.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) list.push(`foreign: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Hồ sơ</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: { role: 'ACCOUNTANT' } } })
  );
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({ json: { data: { roles: [] } } })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
});

type Answer = (route: Route) => unknown;
/** Reads the case once, then answers each PATCH in turn; records method and body of each. */
async function mount(page: Page, saves: Answer[], read = theCase()) {
  const requests: { method: string; body: string | null; auth: string | undefined }[] = [];
  await page.route(CASE_URL, (route) => route.fulfill(read));
  await page.route(MONEY_URL, async (route) => {
    const request = route.request();
    requests.push({
      method: request.method(),
      body: request.postData(),
      auth: request.headers().authorization,
    });
    const reply = await saves.shift()?.(route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('case-ready')).toBeVisible();
  return requests;
}

const field = (page: Page, name: RegExp) => page.getByRole('textbox', { name });
const verified = (page: Page) => field(page, /đã xác minh nội bộ/);
const accepted = (page: Page) => field(page, /hãng chấp nhận/);
const saveButton = (page: Page, name = 'Lưu số tiền') => page.getByRole('button', { name });

test('AC-CAS-02-06: one PATCH of the changed levels; the stored levels and "Đã lưu" show', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const requests = await mount(page, [
    async () => (await held, theCase({ verified_vnd: 1000000 }, 'corr-saved')),
  ]);
  await expect(accepted(page)).toHaveValue('300.000');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await verified(page).fill('1.000.000');
  await saveButton(page).click();
  const busy = saveButton(page, 'Đang lưu…');
  await expect(busy).toHaveAttribute('aria-disabled', 'true');
  await busy.click({ force: true });
  release();
  await expect(page.getByTestId('money-saved')).toContainText('corr-saved');
  await expect(page.getByTestId('case-verified')).toHaveText('1.000.000 đ');
  await expect(page.getByTestId('case-received')).toHaveText('Chưa ghi nhận');
  expect(requests).toEqual([
    { method: 'PATCH', body: '{"verified_vnd":1000000}', auth: 'Bearer session-token' },
  ]);
});

test('AC-CAS-02-07: a bad amount, an emptied level or no change sends nothing', async ({
  page,
}) => {
  const requests = await mount(page, []);
  await verified(page).fill('1,5');
  await accepted(page).fill('');
  await saveButton(page).click();
  await expect(verified(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(accepted(page)).toHaveAttribute('aria-invalid', 'true');
  await verified(page).fill('');
  await accepted(page).fill('300000');
  await saveButton(page).click();
  await expect(page.getByTestId('money-unchanged')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /đã nhận/i })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('AC-CAS-02-07: a closed case shows its levels and no form', async ({ page }) => {
  await mount(page, [], theCase({ status: 'CLOSED_UNRECOVERED' }));
  await expect(page.getByTestId('money-closed-case')).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0);
});

test('AC-CAS-02-08: closed, forbidden, out of scope and unknown answers; saving again settles', async ({
  page,
}) => {
  const requests = await mount(page, [
    () => failure(409, 'CASE_CLOSED'),
    () => failure(403, 'FORBIDDEN'),
    () => failure(404, 'RESOURCE_NOT_FOUND'),
    (route) => route.abort('failed'),
    () => theCase({ accepted_vnd: 450000 }, 'corr-retry'),
  ]);
  await accepted(page).fill('450000');
  for (const [id, code] of [
    ['money-closed', 'corr-CASE_CLOSED'],
    ['money-forbidden', 'corr-FORBIDDEN'],
    ['money-not-found', 'corr-RESOURCE_NOT_FOUND'],
  ]) {
    await saveButton(page).click();
    await expect(page.getByTestId(id)).toContainText(code);
  }
  await saveButton(page).click();
  await expect(page.getByTestId('money-unknown')).toContainText(/Mã tra cứu: [0-9a-f-]{36}/);
  await saveButton(page).click();
  await expect(page.getByTestId('money-saved')).toContainText('corr-retry');
  await expect(page.getByTestId('case-accepted')).toHaveText('450.000 đ');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(requests.map((r) => r.body)).toEqual(Array(5).fill('{"accepted_vnd":450000}'));
});

test('AC-CAS-02-09: a 401 on save signs out with its lookup code across the remount', async ({
  page,
}) => {
  await mount(page, [() => failure(401, 'SESSION_INVALID')]);
  await verified(page).fill('5');
  await saveButton(page).click();
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toContainText('Bạn cần đăng nhập lại');
  await expect(signedOut).toContainText('corr-SESSION_INVALID');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-CAS-02-09: an answer for a session another tab replaced is not used', async ({ page }) => {
  await mount(page, [
    async () => {
      await page.evaluate(() => localStorage.setItem('shipde_token', 'other-token'));
      return failure(401, 'SESSION_INVALID');
    },
  ]);
  await verified(page).fill('5');
  await saveButton(page).click();
  await expect(page.getByTestId('case-replaced')).toContainText('Tải lại trang');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('other-token');
});
