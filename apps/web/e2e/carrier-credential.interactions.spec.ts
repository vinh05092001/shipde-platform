import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-CAR-05 Slice B (AC-CAR-05-07): the real CredentialAction rows, wired the way the SCR-CAR-01
// accounts tab wires them, against stubbed rotateCarrierCredential/revokeCarrierCredential
// answers. Fails on page errors, console errors, foreign or failed requests and any HTTP error
// the test did not declare.
const ORIGIN = 'http://credential.test';
const SECRET = 'ghn-new-token-0123456789';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const ACCOUNTS = [
  { id: id(1), carrier_code: 'GHN', alias: 'GHN Kho Quận 1', status: 'ACTIVE' },
  { id: id(2), carrier_code: 'GHN', alias: 'GHN Kho cũ', status: 'REVOKED' },
];
const ok = (data: object, corr = 'corr-200') => ({
  status: 200,
  json: { data: { id: id(1), ...data }, meta: { correlation_id: corr } },
});
const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: 'backend diagnostic secret', retryable: false },
    meta: { correlation_id: `corr-${status}` },
  },
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { CredentialAction } from './src/features/carriers/credential';
        const accounts = ${JSON.stringify(ACCOUNTS)};
        function Harness() {
          const [lockedFor, setLockedFor] = useState(null);
          const [refreshes, setRefreshes] = useState(0);
          return <div>
            {accounts.map((a) => <section key={a.id} aria-label={a.alias}>
              <h2>{a.carrier_code} - {a.alias}</h2>
              <CredentialAction account={a} token="tok-1"
                locked={lockedFor !== null && lockedFor.token === 'tok-1'}
                onForbidden={(owner) => setLockedFor({ token: owner })}
                onSignIn={() => sessionStorage.setItem('signedOut', '1')}
                onSettled={() => setRefreshes((n) => n + 1)} />
            </section>)}
            <p data-testid="refreshes">{refreshes}</p>
          </div>;
        }
        createRoot(document.getElementById('root')).render(<Harness />);`,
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
type Sent = { op: string; key: string | undefined; body: string | null };
const state = new WeakMap<Page, { problems: string[]; allowed: number[]; sent: Sent[] }>();
let replies: Reply[];

async function open(page: Page, ...first: Reply[]) {
  replies = first;
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
}

test.beforeEach(async ({ page }) => {
  const s = { problems: [] as string[], allowed: [] as number[], sent: [] as Sent[] };
  state.set(page, s);
  page.on('pageerror', (error) => s.problems.push(`pageerror: ${error.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      s.problems.push(`console: ${m.text()}`);
    if (m.text().includes(SECRET)) s.problems.push('token logged');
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
  await page.route(`${ORIGIN}/api/v1/carrier-accounts/*/credential/*`, async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers().authorization).toBe('Bearer tok-1');
    const op = new URL(request.url()).pathname.split('/').pop() ?? '';
    s.sent.push({ op, key: request.headers()['idempotency-key'], body: request.postData() });
    return route.fulfill(replies.shift() ?? failure(500, 'INTERNAL_ERROR'));
  });
});

test.afterEach(async ({ page }) => {
  expect(state.get(page)?.problems).toEqual([]);
  // The token never reaches storage or the URL.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain(SECRET);
  expect(page.url()).not.toContain(SECRET);
});

const allow = (page: Page, ...statuses: number[]) => state.get(page)?.allowed.push(...statuses);
const sent = (page: Page) => state.get(page)?.sent ?? [];
const row = (page: Page, alias: string) => page.getByRole('region', { name: alias });
const dialog = (page: Page) => page.getByRole('dialog');

test('rotation confirms, clears the token and shows the committed version', async ({ page }) => {
  await open(page, ok({ status: 'TESTING', credential_version: 2 }));
  await expect(row(page, 'GHN Kho cũ')).toContainText('đã bị thu hồi');
  await expect(row(page, 'GHN Kho cũ').getByRole('button')).toHaveCount(0);
  await row(page, 'GHN Kho Quận 1')
    .getByRole('button', { name: /Đổi token/ })
    .click();
  await expect(dialog(page)).toContainText('token cũ bị xoá ngay');
  await expect(dialog(page)).toContainText('xác thực hai yếu tố gần đây');
  await dialog(page).getByRole('button', { name: 'Đổi token' }).click();
  await expect(dialog(page)).toContainText('Nhập API token GHN mới');
  expect(sent(page)).toHaveLength(0);
  const axe = new AxeBuilder({ page }).include('[role="dialog"]');
  expect((await axe.analyze()).violations).toEqual([]);
  await dialog(page).getByLabel('API token GHN mới').fill(SECRET);
  await dialog(page).getByRole('button', { name: 'Đổi token' }).click();
  await expect(dialog(page)).toHaveCount(0);
  const result = row(page, 'GHN Kho Quận 1').getByRole('status');
  await expect(result).toContainText('Đã đổi token (phiên bản 2)');
  await expect(result).toContainText('corr-200');
  await expect(page.getByTestId('refreshes')).toHaveText('1');
  expect(sent(page)).toEqual([
    {
      op: 'rotate',
      key: expect.stringMatching(/^[\x21-\x7e]{16,128}$/),
      body: JSON.stringify({ credential: { token: SECRET } }),
    },
  ]);
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('a lost rotation answer replays the same key and token, then commits', async ({ page }) => {
  allow(page, 503);
  await open(
    page,
    failure(503, 'SERVICE_UNAVAILABLE'),
    ok({ status: 'TESTING', credential_version: 3 })
  );
  await row(page, 'GHN Kho Quận 1')
    .getByRole('button', { name: /Đổi token/ })
    .click();
  await dialog(page).getByLabel('API token GHN mới').fill(SECRET);
  await dialog(page).getByRole('button', { name: 'Đổi token' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(dialog(page).getByLabel('API token GHN mới')).toHaveValue('');
  await dialog(page).getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  await expect(row(page, 'GHN Kho Quận 1').getByRole('status')).toContainText('phiên bản 3');
  const [first, second] = sent(page);
  expect(second).toEqual(first);
});

test('stale MFA prompts a fresh sign-in; revocation needs an explicit acknowledgement', async ({
  page,
}) => {
  allow(page, 403);
  await open(
    page,
    failure(403, 'MFA_FRESH_AUTH_REQUIRED'),
    ok({ status: 'REVOKED', credential_version: null })
  );
  await row(page, 'GHN Kho Quận 1')
    .getByRole('button', { name: /Thu hồi/ })
    .click();
  const confirm = dialog(page).getByRole('button', { name: 'Thu hồi token' });
  await expect(confirm).toBeDisabled();
  await dialog(page).getByLabel('Tôi hiểu thao tác này không hoàn tác được.').check();
  await confirm.click();
  const alert = dialog(page).getByRole('alert');
  await expect(alert).toContainText('cần xác thực hai yếu tố gần đây');
  await expect(alert).toContainText('corr-403');
  await expect(alert).not.toContainText('backend diagnostic secret');
  await expect(alert.getByRole('link', { name: /xác thực hai yếu tố/ })).toBeVisible();
  await confirm.click();
  await expect(row(page, 'GHN Kho Quận 1').getByRole('status')).toContainText('Đã thu hồi token');
  expect(sent(page).map((s) => [s.op, s.key, s.body])).toEqual([
    ['revoke', undefined, null],
    ['revoke', undefined, null],
  ]);
});

test('a forbidden answer locks both actions on every row', async ({ page }) => {
  allow(page, 403);
  await open(page, failure(403, 'FORBIDDEN'));
  await row(page, 'GHN Kho Quận 1')
    .getByRole('button', { name: /Đổi token/ })
    .click();
  await dialog(page).getByLabel('API token GHN mới').fill(SECRET);
  await dialog(page).getByRole('button', { name: 'Đổi token' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Chỉ chủ cửa hàng');
  await expect(dialog(page).getByLabel('API token GHN mới')).toHaveValue('');
  await dialog(page).getByRole('button', { name: 'Huỷ' }).click();
  await expect(row(page, 'GHN Kho Quận 1')).toContainText('Bạn không có quyền đổi hoặc thu hồi');
  await expect(row(page, 'GHN Kho Quận 1').getByRole('button')).toHaveCount(0);
});
