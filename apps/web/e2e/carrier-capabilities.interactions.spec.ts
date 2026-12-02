import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { CarrierAccountCapabilities, CarrierCapability } from '@shipde/contracts';

// FEAT-CAR-06 Slice B (AC-CAR-06-08, AC-CAR-06-09): the real CapabilityEvidencePanel bundle
// against stubbed listCarrierCapabilities responses. Fails on page errors, console errors,
// foreign or failed requests and any HTTP error the test did not declare.
const ORIGIN = 'http://capabilities.test';
const API = '/api/v1/carrier-capabilities';
const cap = (capability: string, extra: Partial<CarrierCapability> = {}): CarrierCapability => ({
  capability,
  support: 'SUPPORTED',
  evidence_level: 'VERIFIED_OFFICIAL',
  source: 'CATALOG_DEFAULT',
  source_ref: 'CARRIER-CAPABILITY-MATRIX@2026-08-24',
  observed_at: null,
  verified_for_account: false,
  ...extra,
});
const tested = cap('QUOTE', {
  source: 'CONNECTION_TEST',
  source_ref: 'cmd-quote-1',
  observed_at: '2026-12-01T03:05:00.000Z',
  verified_for_account: true,
});
const account = (n: number, capabilities: CarrierCapability[]): CarrierAccountCapabilities => ({
  carrier_account_id: `00000000-0000-4000-8000-00000000000${n}`,
  carrier_code: 'GHN',
  alias: `GHN Kho Quận ${n} — tài khoản giao hàng nội thành dài để kiểm tra xuống dòng`,
  environment: n === 1 ? 'sandbox' : 'production',
  capabilities,
});
const ok = (data: CarrierAccountCapabilities[], page = 1, pageSize = 50) => ({
  json: { data, meta: { correlation_id: `corr-p${page}`, page, page_size: pageSize } },
});
const failure = (status: number) => ({
  status,
  json: {
    error: { code: 'X', message: 'backend diagnostic secret', retryable: status >= 500 },
    meta: { correlation_id: `corr-${status}` },
  },
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { CapabilityEvidencePanel } from './src/features/carriers/capabilities';
        createRoot(document.getElementById('root')).render(<CapabilityEvidencePanel
          hydrating={false} token="tok-1"
          onSignIn={() => sessionStorage.setItem('signedOut', '1')} />);`,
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
const state = new WeakMap<Page, { problems: string[]; allowed: number[]; pages: string[] }>();
let replies: (Reply | Promise<Reply>)[];

async function open(page: Page, ...first: (Reply | Promise<Reply>)[]) {
  replies = first;
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
}

test.beforeEach(async ({ page }) => {
  const s = { problems: [] as string[], allowed: [] as number[], pages: [] as string[] };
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
  await page.route(`${ORIGIN}${API}?*`, async (route) => {
    const url = new URL(route.request().url());
    expect(route.request().headers().authorization).toBe('Bearer tok-1');
    s.pages.push(`${url.searchParams.get('page')}/${url.searchParams.get('page_size')}`);
    return route.fulfill(await (replies.shift() ?? ok([])));
  });
});

test.afterEach(async ({ page }) => {
  expect(state.get(page)?.problems).toEqual([]);
});

const allow = (page: Page, ...statuses: number[]) => state.get(page)?.allowed.push(...statuses);
const pages = (page: Page) => state.get(page)?.pages;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('verified evidence is told apart from documentation per account', async ({ page }) => {
  await open(
    page,
    ok([
      account(1, [tested, cap('CANCEL')]),
      account(2, [
        cap('CLAIM_TICKET', {
          support: 'PARTNER_CONFIRMATION_REQUIRED',
          evidence_level: 'UNVERIFIED',
        }),
      ]),
    ])
  );
  const first = page.getByRole('region', { name: /GHN · GHN Kho Quận 1/ });
  await expect(first).toContainText('Thử nghiệm (sandbox)');
  await expect(first).toContainText('1/2 năng lực đã xác minh cho tài khoản');
  const quote = first.getByRole('row', { name: /Báo giá/ });
  await expect(quote).toContainText('Đã xác minh cho tài khoản');
  await expect(quote).toContainText('Kiểm tra kết nối');
  await expect(quote).toContainText('cmd-quote-1');
  await expect(quote).toContainText('01/12/2026');
  await expect(quote).toContainText('10:05');
  const cancel = first.getByRole('row', { name: /Hủy vận đơn/ });
  await expect(cancel).toContainText('Chỉ theo tài liệu, chưa xác minh');
  await expect(cancel).toContainText('Chưa ghi nhận');
  const second = page.getByRole('region', { name: /GHN · GHN Kho Quận 2/ });
  await expect(second).toContainText('Thật (production)');
  await expect(second).toContainText('0/1 năng lực đã xác minh cho tài khoản');
  await expect(second.getByRole('row', { name: /Khiếu nại/ })).toContainText('Cần hãng xác nhận');
  await expect(page.getByText('Đã xác minh cho tài khoản', { exact: true })).toHaveCount(1);
  await expect(page.getByText('backend diagnostic')).toHaveCount(0);
  const axe = new AxeBuilder({ page }).include('[aria-labelledby="capabilities-title"]');
  expect((await axe.analyze()).violations).toEqual([]);
  await button(page, 'Làm mới').click();
  await expect(page.getByTestId('capabilities-empty')).toBeVisible();
  expect(pages(page)).toEqual(['1/50', '1/50']);
});

test('pages forward and back, locking navigation while a page loads', async ({ page }) => {
  await open(page, ok([account(1, [tested])], 1, 1));
  await expect(button(page, 'Trang trước')).toBeDisabled();
  let release!: (r: Reply) => void;
  replies.push(new Promise<Reply>((r) => (release = r)));
  await button(page, 'Trang sau').click();
  await expect(button(page, 'Trang sau')).toBeDisabled();
  await expect(button(page, 'Làm mới')).toBeDisabled();
  release(ok([account(2, [cap('QUOTE')])], 2, 1));
  await expect(page.getByRole('region', { name: /GHN Kho Quận 2/ })).toBeVisible();
  await expect(page.getByText('Trang 2')).toBeVisible();
  replies.push(ok([account(1, [tested])], 1, 1));
  await button(page, 'Trang trước').click();
  await expect(page.getByRole('region', { name: /GHN Kho Quận 1/ })).toBeVisible();
  replies.push(ok([], 2, 1));
  await button(page, 'Trang sau').click();
  await expect(page.getByText('Trang này không còn tài khoản nào.')).toBeVisible();
  replies.push(ok([account(1, [tested])], 1, 1));
  await button(page, 'Về trang đầu').click();
  await expect(page.getByRole('region', { name: /GHN Kho Quận 1/ })).toBeVisible();
  expect(pages(page)).toEqual(['1/50', '2/50', '1/50', '2/50', '1/50']);
});

test('empty list points to the Accounts tab', async ({ page }) => {
  await open(page, ok([]));
  const empty = page.getByTestId('capabilities-empty');
  await expect(empty).toContainText('Chưa có tài khoản hãng nào.');
  await empty.getByRole('link', { name: 'Mở Tài khoản hãng' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/settings/carriers`);
});

test('500 and 503 explain nothing changed, show the correlation id and retry', async ({ page }) => {
  allow(page, 500, 503);
  await open(page, failure(500));
  await expect(page.getByTestId('capabilities-loading')).toHaveCount(0);
  const error = page.getByTestId('capabilities-error');
  await expect(error).toContainText('Không có dữ liệu nào thay đổi');
  await expect(error).toContainText('corr-500');
  await expect(button(page, 'Làm mới')).toBeEnabled();
  replies.push(failure(503));
  await button(page, 'Thử lại').click();
  await expect(page.getByTestId('capabilities-unavailable')).toContainText('corr-503');
  await expect(button(page, 'Làm mới')).toBeEnabled();
  replies.push(ok([account(1, [tested])]));
  await button(page, 'Thử lại').click();
  await expect(page.getByTestId('capabilities-list')).toBeVisible();
  await expect(page.getByText('backend diagnostic')).toHaveCount(0);
});

test('a malformed success is an error, never data', async ({ page }) => {
  const forged = cap('CANCEL', { verified_for_account: true });
  await open(page, ok([account(1, [forged])]));
  await expect(page.getByTestId('capabilities-error')).toBeVisible();
  await expect(page.getByText('Đã xác minh cho tài khoản', { exact: true })).toHaveCount(0);
  // D10.4: the header refresh belongs to data and 500/503 only; the error state keeps its own retry.
  await expect(button(page, 'Làm mới')).toHaveCount(0);
  replies.push({ json: { data: [], meta: { correlation_id: '', page: 1, page_size: 50 } } });
  await button(page, 'Thử lại').click();
  await expect(page.getByTestId('capabilities-error')).toBeVisible();
  await expect(button(page, 'Làm mới')).toHaveCount(0);
  expect(pages(page)).toEqual(['1/50', '1/50']);
});

test('403 is its own state and stops further requests', async ({ page }) => {
  allow(page, 403);
  await open(page, failure(403));
  const forbidden = page.getByTestId('capabilities-forbidden');
  await expect(forbidden).toContainText('không có quyền xem năng lực');
  await expect(forbidden).toContainText('corr-403');
  await expect(page.getByRole('button')).toHaveCount(0);
  await forbidden.getByRole('link', { name: 'Về trang Hãng vận chuyển' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/settings/carriers`);
  expect(pages(page)).toEqual(['1/50']);
});

test('401 asks to sign in again and clears the session first', async ({ page }) => {
  allow(page, 401);
  await open(page, failure(401));
  const expired = page.getByTestId('capabilities-expired');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(expired.getByRole('button')).toHaveCount(0);
  await expired.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('signedOut'))).toBe('1');
});

test('400 offers the first page instead of a blind retry', async ({ page }) => {
  allow(page, 400);
  await open(page, failure(400));
  const rejected = page.getByTestId('capabilities-rejected');
  await expect(rejected).toContainText('corr-400');
  await expect(rejected.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  replies.push(ok([account(1, [tested])]));
  await rejected.getByRole('button', { name: 'Về trang đầu' }).click();
  await expect(page.getByTestId('capabilities-list')).toBeVisible();
  expect(pages(page)).toEqual(['1/50', '1/50']);
});
