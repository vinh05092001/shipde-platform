import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-CAR-09 Slice B (AC-CAR-09-08): the real FallbackChecklistAction, wired the way the SCR-CAR-01
// accounts tab wires it, against stubbed getCarrierAccountFallback answers. Fails on page errors,
// console errors, foreign or failed requests and any HTTP error the test did not declare.
const ORIGIN = 'http://carrier-fallback.test';
// The stubbed answers are the contract-checked fixtures: carrier-fallback-contract.unit.spec.ts
// validates them against the OpenAPI schemas, and the live supertest gets the same plan from the
// real endpoint (AC-CAR-09-08 evidence, Work Item D10).
const FIXTURES = JSON.parse(readFileSync(resolve('e2e/carrier-fallback-fixtures.json'), 'utf8'));
const ACCOUNT: string = FIXTURES.account_id;
const PLAN = FIXTURES.plan;
const ok = (body: object = PLAN) => ({ status: 200, json: body });
const failure = (status: number) => ({ status, json: FIXTURES.errors[status] });

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { FallbackChecklistAction } from './src/features/carriers/fallback';
        const account = { id: '${ACCOUNT}', carrier_code: 'GHN', alias: 'Kho Quận 1' };
        // Like SCR-CAR-01, the catalog tab unmounts the account rows.
        function Tabs() {
          const [tab, setTab] = React.useState('accounts');
          return (<>
            <button type="button" onClick={() => setTab('accounts')}>Tài khoản hãng</button>
            <button type="button" onClick={() => setTab('catalog')}>Danh mục hãng vận chuyển</button>
            {tab === 'accounts' ? (
              <section aria-label="Kho Quận 1"><h2>GHN - Kho Quận 1</h2>
                <FallbackChecklistAction account={account} token="tok-1"
                  onSignIn={() => sessionStorage.setItem('signedOut', '1')} />
              </section>) : <p>Danh mục</p>}
          </>);
        }
        createRoot(document.getElementById('root')).render(<Tabs />);`,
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

type Reply = Parameters<Route['fulfill']>[0];
const state = new WeakMap<Page, { problems: string[]; allowed: number[]; reads: number }>();
let replies: (Reply | Promise<Reply>)[];

async function open(page: Page, ...first: (Reply | Promise<Reply>)[]) {
  replies = first;
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
}

test.beforeEach(async ({ page }) => {
  const s = { problems: [] as string[], allowed: [] as number[], reads: 0 };
  state.set(page, s);
  page.on('pageerror', (error) => s.problems.push(`pageerror: ${error.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      s.problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) s.problems.push(`foreign: ${r.url()}`);
  });
  page.on('requestfailed', (r) => s.problems.push(`failed: ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !s.allowed.includes(r.status()))
      s.problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  await page.route(`${ORIGIN}/api/v1/carrier-accounts/*/fallback`, async (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect(request.headers().authorization).toBe('Bearer tok-1');
    expect(new URL(request.url()).pathname.split('/')[4]).toBe(ACCOUNT);
    s.reads += 1;
    return route.fulfill(await (replies.shift() ?? failure(500)));
  });
});

test.afterEach(async ({ page }) => {
  expect(state.get(page)?.problems).toEqual([]);
});

const allow = (page: Page, ...statuses: number[]) => state.get(page)?.allowed.push(...statuses);
const reads = (page: Page) => state.get(page)?.reads ?? 0;
const openButton = (page: Page) => page.getByRole('button', { name: 'Phương án thủ công' });
const dialog = (page: Page) => page.getByRole('dialog');
const deferred = () => {
  let release!: (r: Reply) => void;
  const promise = new Promise<Reply>((r) => (release = r));
  return { promise, release };
};

test('the plan separates unsupported from unavailable and opens a keyboard checklist', async ({
  page,
}) => {
  const reply = deferred();
  await open(page, reply.promise);
  await openButton(page).click();
  await expect(dialog(page).getByRole('status')).toContainText('Đang tải phương án');
  reply.release(ok());
  const table = dialog(page).getByTestId('fallback-table');
  await expect(table.getByRole('row', { name: /Tạo vận đơn/ })).toContainText(
    'Tạm thời không dùng được'
  );
  await expect(table.getByRole('row', { name: /Tra cứu hành trình/ })).toContainText('Dùng API');
  await expect(table.getByRole('row', { name: /Đối soát/ })).toContainText('Chưa hỗ trợ');
  await expect(table.getByRole('row', { name: /Đối soát/ })).toContainText('Trao đổi bằng file');
  await expect(table.getByRole('row', { name: /Khiếu nại/ })).toContainText(
    'Làm thủ công trên cổng hãng'
  );
  await expect(dialog(page)).toContainText('24/08/2026');
  await expect(dialog(page)).toContainText('corr-200');
  // Only non-API capabilities offer steps; nothing offers an API resend.
  await expect(dialog(page).getByRole('button', { name: /Xem các bước/ })).toHaveCount(3);
  await expect(dialog(page).getByRole('button', { name: /Gửi lại|Thử lại/ })).toHaveCount(0);

  const create = dialog(page).getByRole('button', { name: 'Xem các bước Tạo vận đơn' });
  await create.focus();
  await page.keyboard.press('Enter');
  const steps = dialog(page).getByTestId('fallback-checklist');
  await expect(steps.getByRole('heading')).toBeFocused();
  await expect(steps).toContainText('Kết nối tới hãng đang gián đoạn.');
  await expect(steps.getByRole('listitem').first()).toContainText('Đăng nhập cổng Giao Hàng Nhanh');
  // The create step is conditional on the portal check, so a timed-out create is never repeated.
  await expect(steps.getByRole('listitem').nth(1)).toContainText('đã có vận đơn');
  await expect(steps).toContainText('Nếu đã có vận đơn: ghi lại mã vận đơn đó và dừng lại');
  await expect(steps).toContainText('Chỉ khi chưa có vận đơn');
  await expect(steps).toContainText('không gửi lại yêu cầu qua API');
  await dialog(page).getByRole('button', { name: 'Xem các bước Đối soát' }).click();
  await expect(steps).toContainText('Tải file đối soát');
  await expect(steps).toContainText('Chưa có bằng chứng hãng cung cấp API');
  const axe = new AxeBuilder({ page }).include('dialog[open], [role="dialog"]');
  expect((await axe.analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(openButton(page)).toBeFocused();
  expect(reads(page)).toBe(1);
});

test('503 and a malformed answer offer a retry of the read; 404 names the correlation', async ({
  page,
}) => {
  allow(page, 503, 404);
  const malformed = { ...PLAN, data: { ...PLAN.data, account_id: 'another' } };
  await open(page, failure(503), ok(malformed), ok(), failure(404));
  await openButton(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('tạm thời quá tải');
  await expect(dialog(page).getByRole('alert')).toContainText('corr-503');
  await dialog(page).getByRole('button', { name: 'Thử lại' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Chưa tải được phương án');
  await dialog(page).getByRole('button', { name: 'Thử lại' }).click();
  await expect(dialog(page).getByTestId('fallback-table')).toBeVisible();
  await dialog(page)
    .getByRole('button', { name: 'Đóng Phương án thủ công · GHN Kho Quận 1' })
    .click();
  await openButton(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Không tìm thấy tài khoản hãng');
  await expect(dialog(page).getByRole('alert')).toContainText('corr-404');
  await expect(dialog(page).getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(page.getByText('backend diagnostic')).toHaveCount(0);
  expect(reads(page)).toBe(4);
});

test('403 locks the sheet for this session without another read', async ({ page }) => {
  allow(page, 403);
  await open(page, failure(403));
  await openButton(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('không có quyền');
  await expect(dialog(page).getByRole('alert')).toContainText('corr-403');
  await page.keyboard.press('Escape');
  await openButton(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('không có quyền');
  // The lock keeps the correlation of the 403 it came from across close and reopen.
  await expect(dialog(page).getByRole('alert')).toContainText('corr-403');
  await expect(dialog(page).getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  expect(reads(page)).toBe(1);
});

test('the 403 lock and its code survive switching carrier tabs for the same token', async ({
  page,
}) => {
  allow(page, 403);
  await open(page, failure(403));
  await openButton(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('corr-403');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Danh mục hãng vận chuyển' }).click();
  await expect(openButton(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Tài khoản hãng' }).click();
  await openButton(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('không có quyền');
  await expect(dialog(page).getByRole('alert')).toContainText('corr-403');
  await expect(dialog(page).getByTestId('fallback-loading')).toHaveCount(0);
  expect(reads(page)).toBe(1);
});

test('401 asks to sign in again and clears the session first', async ({ page }) => {
  allow(page, 401);
  await open(page, failure(401));
  await openButton(page).click();
  const expired = dialog(page).getByRole('alert');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expired.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('signedOut'))).toBe('1');
});

test('a double activation of the open button sends one read', async ({ page }) => {
  const reply = deferred();
  await open(page, reply.promise);
  // Two clicks in the same task: the second must not start (and abort) another read.
  await openButton(page).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(dialog(page).getByRole('status')).toContainText('Đang tải phương án');
  reply.release(ok());
  await expect(dialog(page).getByTestId('fallback-table')).toBeVisible();
  expect(reads(page)).toBe(1);
});
