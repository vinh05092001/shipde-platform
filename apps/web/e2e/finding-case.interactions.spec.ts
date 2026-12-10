import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Locator, type Page, type Route } from '@playwright/test';

// FEAT-CAS-01 Slice B: the real finding case screen, AuthProvider and fetch decoding run in
// Chromium; only HTTP answers are stubbed through page.route (no app server or database).
const ORIGIN = 'http://finding-case.test';
const FINDING = '11111111-1111-4111-8111-111111111111';
const CASE_URL = `${ORIGIN}/api/v1/findings/${FINDING}/case`;
const SECRET = 'internal detail: relation finding_cases on db-host-7';

const theCase = (status: number, correlation = `corr-${status}`) => ({
  status,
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
      const root = createRoot(document.getElementById('root'));
      window.mountCase = () => root.render(
        <AuthProvider><FindingCaseScreen findingId="${FINDING}" /></AuthProvider>);
      // As in the app: on logout AppShell swaps its chrome for bare content, remounting the page.
      window.mountCaseInShell = () => {
        window.history.replaceState(null, '', '/reconciliation/findings/${FINDING}');
        root.render(<AuthProvider><AppShell defaultOpen>
          <FindingCaseScreen findingId="${FINDING}" />
        </AppShell></AuthProvider>);
      };
      window.unmountCase = () => root.render(null);`,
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
/** Answers each GET and POST of the case in turn; records method, body and auth of each. */
async function mount(page: Page, reads: Answer[], opens: Answer[] = []) {
  const requests: { method: string; body: string | null; auth: string | undefined }[] = [];
  await page.route(CASE_URL, async (route) => {
    const request = route.request();
    const method = request.method();
    requests.push({ method, body: request.postData(), auth: request.headers().authorization });
    const reply = await (method === 'POST' ? opens : reads).shift()?.(route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountCase: () => void }).mountCase());
  return requests;
}

/** Mounts the screen inside the real AppShell (with its navigation reads), as the route does. */
async function mountInShell(page: Page, reads: Answer[]) {
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: { role: 'ACCOUNTANT' } } })
  );
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({ json: { data: { roles: [] } } })
  );
  await page.route(CASE_URL, async (route) => {
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    const reply = await reads.shift()?.(route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() =>
    (window as unknown as { mountCaseInShell: () => void }).mountCaseInShell()
  );
}

const openButton = (page: Page, name: string | RegExp = 'Mở hồ sơ') =>
  page.getByRole('button', { name, exact: typeof name === 'string' });

async function expectLookup(panel: Locator, value: string | RegExp) {
  const reference = panel.getByText(value, { exact: typeof value === 'string' });
  await expect(reference).toHaveCount(1);
  await expect(reference).toBeHidden();
  await panel.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
}

test('AC-CAS-01-07: loading, then the case with its finding and four money levels', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const requests = await mount(page, [async () => (await held, theCase(200))]);
  await expect(page.getByRole('status')).toContainText('Đang tải hồ sơ');
  release();
  await expect(page.getByTestId('case-ready')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hồ sơ phát hiện đối soát');
  await expect(page.getByText(FINDING, { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('case-state')).toHaveText('Nghi ngờ');
  await expect(page.getByTestId('case-state')).toHaveAttribute('data-tone', 'warn');
  await expect(page.getByTestId('case-finding-type')).toHaveText('Lệch khối lượng');
  await expect(page.getByTestId('case-waybill')).toHaveText('GHN123456');
  await expect(page.getByTestId('case-suspected')).toHaveText('1.250.000 đ');
  await expect(page.getByTestId('case-verified')).toHaveText('Chưa ghi nhận');
  await expect(page.getByTestId('case-accepted')).toHaveText('300.000 đ');
  await expect(page.getByTestId('case-opened-at')).toHaveText('10:15 04/12/2026');
  const amounts = page.getByRole('region', { name: 'Số tiền' });
  await expect(amounts.getByRole('group', { name: 'Nghi ngờ: 1.250.000 đ' })).toBeVisible();
  await expect(
    amounts.getByRole('group', { name: 'Đã xác minh nội bộ: Chưa ghi nhận' })
  ).toHaveAttribute('data-tone', 'neutral');
  await expectLookup(page.getByTestId('case-opened-by'), '33333333-3333-4333-8333-333333333333');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(requests).toEqual([{ method: 'GET', body: null, auth: 'Bearer session-token' }]);
});

test('AC-CAS-01-08: no case is the empty state; one POST without body opens it', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const requests = await mount(
    page,
    [() => failure(404, 'CASE_NOT_OPENED')],
    [async () => (await held, theCase(201, 'corr-opened'))]
  );
  await expect(page.getByTestId('case-empty')).toContainText('chưa có hồ sơ');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await openButton(page).click();
  const busy = openButton(page, 'Đang mở…');
  await expect(busy).toHaveAttribute('aria-disabled', 'true');
  await busy.click({ force: true });
  release();
  await expectLookup(page.getByTestId('case-created'), 'corr-opened');
  await expect(page.getByTestId('case-state')).toHaveText('Nghi ngờ');
  expect(requests.filter((r) => r.method === 'POST')).toEqual([
    { method: 'POST', body: null, auth: 'Bearer session-token' },
  ]);
});

test('AC-CAS-01-08: a 200 open says the finding already had this case', async ({ page }) => {
  await mount(page, [() => failure(404, 'CASE_NOT_OPENED')], [() => theCase(200)]);
  await openButton(page).click();
  await expect(page.getByTestId('case-existing')).toContainText('đã có hồ sơ');
});

test('AC-CAS-01-09: 403 is the forbidden state, 404 the not-found state', async ({ page }) => {
  await mount(page, [() => failure(403, 'FORBIDDEN')]);
  await expectLookup(page.getByTestId('state-forbidden'), 'corr-FORBIDDEN');
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('AC-CAS-01-09: an unknown finding is not found, with no open action', async ({ page }) => {
  await mount(page, [() => failure(404, 'RESOURCE_NOT_FOUND')]);
  await expectLookup(page.getByTestId('case-not-found'), 'corr-RESOURCE_NOT_FOUND');
  await expect(openButton(page)).toHaveCount(0);
});

test('AC-CAS-01-09: a 404 on the open says this account cannot open it', async ({ page }) => {
  await mount(
    page,
    [() => failure(404, 'CASE_NOT_OPENED')],
    [() => failure(404, 'RESOURCE_NOT_FOUND')]
  );
  await openButton(page).click();
  await expect(page.getByTestId('case-open-not-found')).toContainText('không mở được');
  // The native technical disclosure is not an open/retry action.
  await expect(page.locator('button, [role="button"]')).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('AC-CAS-01-10: a 401 signs out and shows sign-in with its lookup code', async ({ page }) => {
  await mount(page, [() => failure(401, 'SESSION_INVALID')]);
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toContainText('Bạn cần đăng nhập lại');
  await expectLookup(signedOut, 'corr-SESSION_INVALID');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-CAS-01-10: under AppShell a 401 open keeps its lookup code across the remount, once', async ({
  page,
}) => {
  await mountInShell(page, [
    () => failure(404, 'CASE_NOT_OPENED'),
    () => failure(401, 'SESSION_INVALID'),
  ]);
  const frame = page.locator('#shell-content');
  await frame.getByRole('button', { name: 'Mở hồ sơ', exact: true }).click();
  // Logout drops the shell chrome, so the whole screen remounts outside it.
  await expect(frame).toHaveCount(0);
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toContainText('Bạn cần đăng nhập lại');
  await expectLookup(signedOut, 'corr-SESSION_INVALID');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  // A later signed-out mount of the finding cannot replay the ended session's code.
  await page.evaluate(() => (window as unknown as { unmountCase: () => void }).unmountCase());
  await expect(signedOut).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { mountCase: () => void }).mountCase());
  await expect(signedOut).toContainText('Bạn cần đăng nhập lại');
  await expect(signedOut).not.toContainText('corr-SESSION_INVALID');
});

test('AC-CAS-01-10: an answer for a session another tab replaced is not shown', async ({
  page,
}) => {
  await mount(page, [
    async () => {
      await page.evaluate(() => localStorage.setItem('shipde_token', 'other-token'));
      return failure(401, 'SESSION_INVALID');
    },
  ]);
  await expect(page.getByTestId('case-replaced')).toContainText('Tải lại trang');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('other-token');
});

test('AC-CAS-01-11: a failed or off-contract read shows the error state; retry reads again', async ({
  page,
}) => {
  const requests = await mount(page, [
    () => failure(503, 'SERVICE_UNAVAILABLE'),
    () => ({ status: 200, json: { data: { id: 'x' }, meta: { correlation_id: 'corr-bad' } } }),
    () => theCase(200),
  ]);
  await expectLookup(page.getByTestId('state-error'), 'corr-SERVICE_UNAVAILABLE');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expectLookup(page.getByTestId('state-error'), 'corr-bad');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('case-ready')).toBeVisible();
  expect(requests.map((r) => r.method)).toEqual(['GET', 'GET', 'GET']);
});

test('AC-CAS-01-11: 409, then a network error, then retry of the same open settles', async ({
  page,
}) => {
  const requests = await mount(
    page,
    [() => failure(404, 'CASE_NOT_OPENED')],
    [
      () => failure(409, 'CONFLICT'),
      (route) => route.abort('failed'),
      () => theCase(200, 'corr-retry'),
    ]
  );
  await openButton(page).click();
  const unknown = page.getByTestId('case-open-unknown');
  await expectLookup(unknown, 'corr-CONFLICT');
  await openButton(page, 'Thử lại').click();
  await expectLookup(unknown, /^[0-9a-f-]{36}$/);
  await expect(unknown).toContainText(/Mã tra cứu: [0-9a-f-]{36}/);
  await openButton(page, 'Thử lại').click();
  await expectLookup(page.getByTestId('case-existing'), 'corr-retry');
  const posts = requests.filter((r) => r.method === 'POST');
  expect(posts).toHaveLength(3);
  expect(posts.every((r) => r.body === null)).toBe(true);
});

test('clears discrepancy evidence after the server denies access', async ({ page }) => {
  const path = `${ORIGIN}/api/v1/findings/${FINDING}/attachments`;
  const attachmentId = '55555555-5555-4555-8555-555555555555';
  const calls: string[] = [];
  await page.route(`${path}?**`, (route) => {
    calls.push(route.request().headers().authorization ?? '');
    return route.fulfill({
      json: {
        success: true,
        data: [
          {
            id: attachmentId,
            merchant_id: 'm1',
            entity_type: 'DISCREPANCY',
            entity_id: FINDING,
            file_name: 'bang-chung.png',
            file_size: 68,
            mime_type: 'image/png',
            checksum_sha256: '0'.repeat(64),
            storage_key: 'fixture-store',
            uploaded_by: 'u1',
            branch_id: null,
            warehouse_id: null,
            status: 'ACTIVE',
            retention_days: 30,
            expires_at: null,
            created_at: '2026-12-04T03:15:00Z',
            updated_at: '2026-12-04T03:15:00Z',
            metadata: { scan_status: 'CLEAN' },
          },
        ],
        meta: { correlation_id: 'corr-evidence', page: 1, page_size: 10, total: 1 },
      },
    });
  });
  await page.route(`${path}/${attachmentId}/download`, (route) =>
    route.fulfill(failure(403, 'SCOPE_FORBIDDEN'))
  );
  await mount(page, [() => theCase(200)]);
  const panel = page.getByRole('region', { name: 'Tệp đính kèm của phát hiện' });
  await expect(panel.getByText('bang-chung.png')).toBeVisible();
  expect(calls).toEqual(['Bearer session-token']);
  await panel.getByRole('button', { name: 'Tải tệp bang-chung.png' }).click();
  await expect(panel.getByRole('alert')).toContainText('Phát hiện nằm ngoài phạm vi được cấp.');
  await expect(panel.getByText('bang-chung.png')).toHaveCount(0);
  await expect(panel.getByText(SECRET)).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Tải ảnh lên' })).toHaveCount(0);
});
