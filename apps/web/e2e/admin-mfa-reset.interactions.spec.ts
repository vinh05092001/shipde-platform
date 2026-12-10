import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-AUTH-05 B2. Stubbed transport only: these tests prove how SCR-USR-01 uses the admin MFA
// reset contract. Authorization, atomicity and idempotency are covered by the API Supertests.
const ORIGIN = 'http://users.test';
const SELF = '00000000-0000-4000-8000-000000000001';
// Seeded and PostgreSQL ids are any canonical 8-4-4-4-12 hex UUID, not only RFC 4122 v1-v8.
const OTHER = 'b0000000-0000-0000-0000-000000000002';
const SECOND = '00000000-0000-4000-8000-000000000003';
const RESET_PATH = `/api/v1/users/${OTHER}/mfa/reset`;
const SERVER_TEXT = 'SERVER-ONLY-TEXT';
const member = (id: string, full_name: string) => ({
  id,
  full_name,
  email: `${id.slice(-1)}@example.test`,
  phone: null,
  role: 'OPS_CSKH',
  store_scopes: [],
  warehouse_scopes: [],
  carrier_account_scopes: [],
  status: 'ACTIVE',
  created_at: '2026-12-01T00:00:00.000Z',
  last_active_at: null,
});
const success = (over: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) => ({
  data: {
    target_user_id: OTHER,
    reset: true,
    revoked_sessions_count: 2,
    message: SERVER_TEXT,
    ...over,
  },
  meta: { correlation_id: 'corr-ok-1', ...meta },
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { UserManagementTab } from './src/components/UserManagementTab';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        function SessionProbe() { window.endSession = useAuth().logout; return null; }
        createRoot(document.getElementById('root')).render(
          <AuthProvider><SessionProbe /><UserManagementTab /></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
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

type Sent = { key: string; body: unknown };
const problems = new WeakMap<Page, string[]>();
const allowed = new WeakMap<Page, number[]>();
let resetHandler: (route: Route) => Promise<void>;
let sent: Sent[];

const reply = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const failure = (code: string) => ({
  error: { code, message: SERVER_TEXT, retryable: false },
  meta: { correlation_id: `corr-${code}` },
});

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  problems.set(page, seen);
  allowed.set(page, []);
  sent = [];
  resetHandler = (route) => reply(route, 200, success());
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      seen.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    const ok = url.pathname === RESET_PATH && allowed.get(page)!.includes(response.status());
    if (response.status() >= 400 && !ok) seen.push(`HTTP ${response.status()}: ${url.pathname}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === RESET_PATH) {
      sent.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      return resetHandler(route);
    }
    if (path === '/api/v1/users') {
      const data = [
        member(SELF, 'Chủ shop'),
        member(OTHER, 'Trần Thị Hoa'),
        member(SECOND, 'Lê Minh'),
      ];
      return reply(route, 200, {
        data,
        meta: { page: 1, limit: 20, total: data.length, total_pages: 1, correlation_id: 'list' },
      });
    }
    if (path === '/api/v1/invitations') {
      // The invitations tab badge reads the pending count up front.
      return reply(route, 200, {
        data: [],
        meta: { total: 0, page: 1, limit: 1, correlation_id: 'invite-count' },
      });
    }
    // FEAT-COM-03 B1 resolves bulk permission from /me + /roles; none is granted here.
    if (path === '/api/v1/me' || path === '/api/v1/roles') {
      return reply(route, 200, { data: { role: 'OWNER', roles: [] }, meta: {} });
    }
    seen.push(`no fixture: ${path}`);
    return reply(route, 200, { data: [], meta: { correlation_id: 'none' } });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(
    ([self]) => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: self, role: 'OWNER', full_name: 'Chủ shop' })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
    },
    [SELF]
  );
  await page.addScriptTag({ content: script });
  await page.getByTestId(`row-actions-${OTHER}`).click();
  await expect(page.getByTestId(`mfa-reset-btn-${OTHER}`)).toBeVisible();
  await page.keyboard.press('Escape');
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const allow = (page: Page, ...statuses: number[]) => allowed.get(page)!.push(...statuses);
const hold = () => {
  let release!: (respond: (route: Route) => Promise<void>) => void;
  const answer = new Promise<(route: Route) => Promise<void>>((done) => (release = done));
  resetHandler = async (route) => (await answer)(route);
  return (respond: (route: Route) => Promise<void>) => release(respond);
};
async function fillAndSubmit(page: Page, reason = '  Mất điện thoại  ') {
  await page.getByTestId(`row-actions-${OTHER}`).click();
  await page.getByTestId(`mfa-reset-btn-${OTHER}`).click();
  await page.getByTestId('mfa-reset-reason').fill(reason);
  await page.getByTestId('mfa-reset-confirm').check();
  await page.getByTestId('mfa-reset-submit').click();
}

test('owner resets another user once; Enter is ignored while the request is pending', async ({
  page,
}) => {
  await expect(page.getByTestId(`mfa-reset-btn-${SELF}`)).toHaveCount(0);
  // The owner's own row menu, when present, must not offer a self-reset either.
  const selfActions = page.getByTestId(`row-actions-${SELF}`);
  if ((await selfActions.count()) > 0) {
    await selfActions.click();
    await expect(page.getByTestId(`mfa-reset-btn-${SELF}`)).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  await page.getByTestId(`row-actions-${OTHER}`).click();
  await page.getByTestId(`mfa-reset-btn-${OTHER}`).click();
  const axe = await new AxeBuilder({ page }).include('dialog[open], [role="dialog"]').analyze();
  expect(axe.violations).toEqual([]);
  await page.getByTestId('mfa-reset-submit').click();
  await expect(page.getByText('Hãy nhập lý do đặt lại.')).toBeVisible();
  await page.getByTestId('mfa-reset-reason').fill('Mất điện thoại');
  await page.getByTestId('mfa-reset-submit').click();
  await expect(page.getByText('Hãy xác nhận bạn đã hiểu hậu quả.')).toBeVisible();
  expect(sent).toHaveLength(0);
  await page.getByTestId('mfa-reset-reason').fill('  Mất điện thoại  ');
  await page.getByTestId('mfa-reset-confirm').check();
  const release = hold();
  await page.getByTestId('mfa-reset-submit').click();
  await expect(page.getByTestId('mfa-reset-submit')).toHaveText('Đang đặt lại…');
  await expect(page.getByTestId('mfa-reset-reason')).toBeDisabled();
  await page.getByTestId('mfa-reset-submit').press('Enter');
  await page.getByTestId('mfa-reset-submit').click({ force: true });
  expect(sent).toHaveLength(1);
  expect(sent[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(sent[0].body).toEqual({ reason: 'Mất điện thoại' });
  release((route) => reply(route, 200, success()));
  const done = page.getByTestId('mfa-reset-done');
  await expect(done).toContainText('Trần Thị Hoa');
  await expect(done).toContainText('Đã đăng xuất 2 phiên');
  await expect(done).toContainText('corr-ok-1');
  await expect(page.locator('dialog[open], [role="dialog"]')).toHaveCount(0);
  await done.getByRole('button', { name: 'Đã hiểu' }).click();
  await expect(done).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

test('a lost or malformed answer keeps the frozen command and retries it unchanged', async ({
  page,
}) => {
  allow(page, 503);
  const answers: ((route: Route) => Promise<void>)[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 503, '<html>', { 'x-correlation-id': 'corr-hdr-503' }),
    (route) => reply(route, 200, success({ extra: 1 })),
    (route) => reply(route, 200, success({ target_user_id: SECOND })),
    (route) => reply(route, 200, success({ reset: false })),
    (route) => reply(route, 200, success({}, { page: 1 })),
    // The binding to the requested user ignores hex case.
    (route) => reply(route, 200, success({ target_user_id: OTHER.toUpperCase() })),
  ];
  resetHandler = (route) => answers.shift()!(route);
  await fillAndSubmit(page, 'Mất máy');
  const uncertain = page.getByTestId('mfa-reset-uncertain');
  await expect(uncertain).toContainText(/Mã tra cứu: web-[0-9a-f]{32}/);
  await expect(page.getByTestId('mfa-reset-reason')).toBeDisabled();
  await expect(page.getByTestId('mfa-reset-reason')).toHaveValue('Mất máy');
  for (const correlation of ['corr-hdr-503', 'corr-ok-1', 'corr-ok-1', 'corr-ok-1', 'corr-ok-1']) {
    await page.getByRole('button', { name: 'Gửi lại đúng yêu cầu này' }).click();
    await expect(uncertain).toContainText(correlation);
  }
  await page.getByRole('button', { name: 'Gửi lại đúng yêu cầu này' }).click();
  await expect(page.getByTestId('mfa-reset-done')).toBeVisible();
  expect(sent).toHaveLength(7);
  expect(new Set(sent.map((entry) => entry.key)).size).toBe(1);
  expect(sent.every((entry) => JSON.stringify(entry.body) === '{"reason":"Mất máy"}')).toBe(true);
});

test('a 403 that arrives after the dialog closed still locks every reset button', async ({
  page,
}) => {
  allow(page, 403);
  const release = hold();
  await fillAndSubmit(page);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.locator('dialog[open], [role="dialog"]')).toHaveCount(0);
  release((route) => reply(route, 403, 'not json', { 'x-correlation-id': 'corr-late-403' }));
  const locked = page.getByTestId('mfa-reset-locked');
  await expect(locked).toContainText('Bạn không có quyền đặt lại MFA');
  await expect(locked).toContainText('corr-late-403');
  await expect(page.getByTestId(`mfa-reset-btn-${OTHER}`)).toBeDisabled();
  await expect(page.getByTestId(`mfa-reset-btn-${SECOND}`)).toBeDisabled();
  expect(sent).toHaveLength(1);
});

test('MFA_FRESH_AUTH_REQUIRED locks the open dialog with its own guidance', async ({ page }) => {
  allow(page, 403);
  resetHandler = (route) => reply(route, 403, failure('MFA_FRESH_AUTH_REQUIRED'));
  await fillAndSubmit(page);
  await expect(page.getByTestId('mfa-reset-error')).toContainText('đã xác thực hai yếu tố');
  await expect(page.getByTestId('mfa-reset-submit')).toBeDisabled();
  await expect(page.getByTestId('mfa-reset-reason')).toBeDisabled();
  await page.getByRole('button', { name: 'Đóng Đặt lại xác thực hai yếu tố' }).click();
  await expect(page.getByTestId('mfa-reset-locked')).toContainText('corr-MFA_FRESH_AUTH_REQUIRED');
});

test('400, 404 and 409 settle without change and the next try gets a new key', async ({ page }) => {
  allow(page, 400, 404, 409);
  const cases: [number, string, RegExp][] = [
    [400, 'VALIDATION_ERROR', /chưa bật xác thực hai yếu tố/],
    [404, 'NOT_FOUND', /Không tìm thấy người dùng/],
    [409, 'IDEMPOTENCY_CONFLICT', /hãy gửi lại/],
  ];
  await page.getByTestId(`row-actions-${OTHER}`).click();
  await page.getByTestId(`mfa-reset-btn-${OTHER}`).click();
  await page.getByTestId('mfa-reset-reason').fill('Mất máy');
  await page.getByTestId('mfa-reset-confirm').check();
  for (const [status, code, text] of cases) {
    resetHandler = (route) => reply(route, status, failure(code));
    await page.getByTestId('mfa-reset-submit').click();
    await expect(page.getByTestId('mfa-reset-error')).toContainText(text);
    await expect(page.getByTestId('mfa-reset-error')).toContainText(`corr-${code}`);
    await expect(page.getByTestId('mfa-reset-reason')).toBeEnabled();
  }
  expect(new Set(sent.map((entry) => entry.key)).size).toBe(3);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.getByTestId(`mfa-reset-btn-${OTHER}`)).toBeEnabled();
});

test('a 401 signs the admin out before offering sign-in, whatever its body', async ({ page }) => {
  allow(page, 401);
  resetHandler = (route) => reply(route, 401, '');
  await fillAndSubmit(page);
  await expect(page.getByTestId('mfa-reset-signed-out')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.locator('dialog[open], [role="dialog"]')).toHaveCount(0);
});

test('ending the session aborts the pending reset and drops its late answer', async ({ page }) => {
  const release = hold();
  await fillAndSubmit(page);
  await expect(page.getByTestId('mfa-reset-submit')).toHaveText('Đang đặt lại…');
  const aborted = page.waitForEvent('requestfailed', (r) => r.url().endsWith(RESET_PATH));
  await page.evaluate(() => (window as unknown as { endSession: () => void }).endSession());
  await aborted;
  await expect(page.locator('dialog[open], [role="dialog"]')).toHaveCount(0);
  release((route) => reply(route, 200, success()).catch(() => undefined));
  await expect(page.getByTestId('mfa-reset-done')).toHaveCount(0);
  await expect(page.getByTestId('mfa-reset-locked')).toHaveCount(0);
});
