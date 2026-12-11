import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { contractErrors } from './openapi-response';

// FEAT-TRK-01 Slice B (AC-TRK-01-07): real CarriersSettingsPage + AuthProvider + WebhookSecretAction
// + WebhookSecretDialog compiled with real Tailwind CSS (globals.css) against stubbed A2b endpoints.
// Every on-contract 200/4xx stub is checked against docs/product-spec/contracts/openapi.yaml.
const preview = process.env.TRK01_PREVIEW_ORIGIN;
const ORIGIN = preview || 'https://localhost';
if (preview && new URL(preview).hostname !== '127.0.0.1')
  throw new Error('Use a loopback production preview');
const SHOP_A = '11111111-1111-4111-8111-111111111111';
const SHOP_B = '22222222-2222-4222-8222-222222222222';
const USER_OWNER = '55555555-5555-4555-8555-555555555555';
const CUSTOM_ROLE_ID = '66666666-6666-4666-8666-666666666666';
const ACC_ACTIVE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ACC_SECOND = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const ACC_REVOKED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const ACC_DRAFT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';

// Use disposable signing values and keep browser recordings off, including failure snapshots.
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });
const copyPrompt = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
test.beforeAll(() => {
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
});
test.afterAll(() => {
  if (copyPrompt === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = copyPrompt;
});
const SYNTHETIC_V1 = randomBytes(32).toString('hex');
const SYNTHETIC_V2 = randomBytes(32).toString('hex');
const SYNTHETIC_V3 = randomBytes(32).toString('hex');
const BACKEND_DIAGNOSTIC = 'INTERNAL-BACKEND-DIAGNOSTIC-NEVER-RENDER';

interface SentCall {
  accountId: string;
  op: 'reveal' | 'rotate';
  auth: string | undefined;
  contentType: string | undefined;
  idempotencyKey: string | undefined;
  body: string | null;
}

interface StubReply {
  status: number;
  json: unknown;
  headers?: Record<string, string>;
}

interface HarnessState {
  problems: string[];
  allowedStatuses: number[];
  sent: SentCall[];
  meReply: StubReply;
  reveals: Array<StubReply | (() => Promise<StubReply>)>;
  rotates: Array<StubReply | (() => Promise<StubReply>)>;
}

let assets: Promise<{ pageScript: string; switchScript: string; css: string }> | null = null;

function bunBundle(webRoot: string, name: string, contents: string): string {
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `${name}-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(entry, contents, 'utf8');
  try {
    return execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--format=iife',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="development"',
        '--define',
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(ORIGIN)}`,
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
}

async function buildAssets() {
  const webRoot = resolve(process.cwd());
  const require = createRequire(resolve(webRoot, 'package.json'));

  const pageScript = bunBundle(
    webRoot,
    'webhook-secret-page',
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import Settings from '../../src/app/settings/carriers/page';
import { AuthProvider } from '../../src/context/AuthContext';
(window as unknown as { mountSettings: () => void }).mountSettings = () =>
  createRoot(document.getElementById('root')!).render(
    <AuthProvider><Settings /></AuthProvider>
  );
`
  );

  const switchScript = bunBundle(
    webRoot,
    'webhook-secret-switch',
    `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { WebhookSecretAction } from '../../src/features/carriers/webhook-secret';
const accounts = [
  { id: '${ACC_ACTIVE}', carrier_code: 'GHN', alias: 'GHN Kho Chinh', status: 'ACTIVE', scope: { shop_id: '${SHOP_A}' } },
  { id: '${ACC_SECOND}', carrier_code: 'GHTK', alias: 'GHTK Kho Phu', status: 'ACTIVE', scope: { shop_id: '${SHOP_A}' } },
];
function SwitchHarness() {
  const [token, setToken] = useState('tok-session-1');
  const [shopId, setShopId] = useState('${SHOP_A}');
  const [idx, setIdx] = useState(0);
  const [mount, setMount] = useState(0);
  const [lockedFor, setLockedFor] = useState<string | null>(null);
  return (
    <main className="p-4 space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" data-testid="switch-session" onClick={() => {localStorage.setItem('shipde_token','tok-session-2');setToken('tok-session-2');}}>
          Switch session
        </button>
        <button type="button" data-testid="switch-shop" onClick={() => setShopId('${SHOP_B}')}>
          Switch shop
        </button>
        <button type="button" data-testid="switch-account" onClick={() => setIdx((i) => (i === 0 ? 1 : 0))}>
          Switch account
        </button>
        <button type="button" data-testid="remount-action" onClick={() => setMount((i) => i + 1)}>
          Remount webhook action
        </button>
      </div>
      <p data-testid="active-scope">{shopId}:{accounts[idx].id}</p>
      <WebhookSecretAction
        key={mount}
        account={accounts[idx]}
        token={token}
        shopId={shopId}
        ownerStatus="owner"
        locked={lockedFor === token}
        onForbidden={setLockedFor}
        onSignIn={() => sessionStorage.setItem('signedOut', '1')}
        onSettled={() => {}}
      />
    </main>
  );
}
(window as unknown as { mountSwitchHarness: () => void }).mountSwitchHarness = () =>
  createRoot(document.getElementById('root')!).render(<SwitchHarness />);
`
  );

  const tailwind = require('@tailwindcss/postcss');
  const postcss = require(
    createRequire(require.resolve('@tailwindcss/postcss')).resolve('postcss')
  );
  const from = resolve(webRoot, 'src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);\r?\n/m, '');
  const css = await postcss([tailwind({ base: webRoot })]).process(source, { from });
  return {
    pageScript,
    switchScript,
    css: css.css as string,
  };
}

function makeMeReply(over: Record<string, unknown> = {}): StubReply {
  const json = {
    data: {
      id: USER_OWNER,
      merchant_id: SHOP_A,
      email: 'owner.synthetic@example.invalid',
      phone: null,
      full_name: 'Chủ Cửa Hàng Tổng Hợp',
      role: 'OWNER',
      status: 'ACTIVE',
      avatar_url: null,
      language: 'vi',
      timezone: 'Asia/Ho_Chi_Minh',
      default_warehouse_id: null,
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      custom_role_id: null,
      merchant: { id: SHOP_A, name: 'Cửa hàng Mẫu Minh Khai' },
      created_at: '2026-12-01T00:00:00.000Z',
      ...over,
    },
    meta: { correlation_id: 'corr-me-owner' },
  };
  expect(contractErrors('getMe', 200, json)).toEqual([]);
  return { status: 200, json };
}

function makeSecretReply(
  op: 'reveal' | 'rotate',
  accountId: string,
  over: Record<string, unknown> = {},
  corr = 'corr-wh-200'
): StubReply {
  const json = {
    data: {
      account_id: accountId,
      key_version: op === 'rotate' ? 2 : 1,
      signature_prefix: op === 'rotate' ? 'v2' : 'v1',
      secret: op === 'rotate' ? SYNTHETIC_V2 : SYNTHETIC_V1,
      secret_encoding: 'hex',
      previous_key_version: op === 'rotate' ? 1 : null,
      previous_expires_at: op === 'rotate' ? '2026-12-06T09:00:00.000Z' : null,
      rotated_at: op === 'rotate' ? '2026-12-06T08:00:00.000Z' : null,
      ...over,
    },
    meta: { correlation_id: corr },
  };
  const operationId = op === 'rotate' ? 'rotateCarrierWebhookSecret' : 'revealCarrierWebhookSecret';
  expect(contractErrors(operationId, 200, json)).toEqual([]);
  return {
    status: 200,
    json,
    headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': corr },
  };
}

function makeErrorReply(status: number, code: string, corr = `corr-${status}`): StubReply {
  const json = {
    error: { code, message: BACKEND_DIAGNOSTIC, retryable: status >= 500 },
    meta: { correlation_id: corr },
  };
  return {
    status,
    json,
    headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': corr },
  };
}

const ACCOUNTS_LIST = [
  {
    id: ACC_ACTIVE,
    carrier_code: 'GHN',
    alias: 'Tài khoản mô phỏng · DEMO',
    environment: 'production',
    permission_profile: 'ACTION',
    scope: { shop_id: SHOP_A, warehouse_id: null },
    status: 'ACTIVE',
    health: 'HEALTHY',
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    id: ACC_SECOND,
    carrier_code: 'GHTK',
    alias: 'GHTK Kho Hà Nội',
    environment: 'sandbox',
    permission_profile: 'OBSERVE',
    scope: { shop_id: SHOP_A, warehouse_id: null },
    status: 'TESTING',
    health: 'UNKNOWN',
    created_at: '2026-12-02T00:00:00.000Z',
  },
  {
    id: ACC_REVOKED,
    carrier_code: 'GHN',
    alias: 'GHN Tài khoản đã thu hồi',
    environment: 'sandbox',
    permission_profile: 'OBSERVE',
    scope: { shop_id: SHOP_A, warehouse_id: null },
    status: 'REVOKED',
    health: 'UNKNOWN',
    created_at: '2026-12-03T00:00:00.000Z',
  },
  {
    id: ACC_DRAFT,
    carrier_code: 'JT',
    alias: 'J&T Nháp chưa kết nối',
    environment: 'sandbox',
    permission_profile: 'OBSERVE',
    scope: { shop_id: SHOP_A, warehouse_id: null },
    status: 'DRAFT',
    health: 'UNKNOWN',
    created_at: '2026-12-04T00:00:00.000Z',
  },
];

const harnessByPage = new WeakMap<Page, HarnessState>();

async function setupRoutes(page: Page, initialMe = makeMeReply()) {
  const h: HarnessState = {
    problems: [],
    allowedStatuses: [],
    sent: [],
    meReply: initialMe,
    reveals: [],
    rotates: [],
  };
  harnessByPage.set(page, h);

  page.on('pageerror', () => h.problems.push('page error'));
  page.on('console', (m) => {
    const text = m.text();
    if (m.type() === 'error' && !text.startsWith('Failed to load resource')) {
      h.problems.push('browser console error');
    }
    if (text.includes(SYNTHETIC_V1) || text.includes(SYNTHETIC_V2) || text.includes(SYNTHETIC_V3)) {
      h.problems.push('secret leaked to console');
    }
  });
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.origin !== ORIGIN && !(preview && u.hostname === 'fonts.googleapis.com'))
      h.problems.push('foreign request');
    if (
      r.url().includes(SYNTHETIC_V1) ||
      r.url().includes(SYNTHETIC_V2) ||
      r.url().includes(SYNTHETIC_V3)
    ) {
      h.problems.push('secret leaked to request URL');
    }
  });
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText !== 'net::ERR_ABORTED') {
      h.problems.push(`request failed: ${r.failure()?.errorText ?? 'unknown'}`);
    }
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !h.allowedStatuses.includes(r.status())) {
      h.problems.push(`unexpected HTTP ${r.status()}`);
    }
  });

  await page.route('**/*', (route) => {
    const request = route.request();
    if (preview && new URL(request.url()).origin === ORIGIN && request.method() === 'GET')
      return route.continue();
    h.problems.push('unmocked network request');
    return route.abort();
  });
  if (preview) {
    await page.route('https://fonts.googleapis.com/**', (route) =>
      route.fulfill({ contentType: 'text/css', body: '' })
    );
  } else {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    );
  }
  await page.route('**/api/v1/**', (route) => {
    h.problems.push('unexpected API request');
    return route.fulfill({ status: 404, body: '' });
  });
  if (preview)
    await page.route('**/api/v1/roles', (route) =>
      route.fulfill({ json: { data: { roles: [] } } })
    );
  await page.route(/\/api\/v1\/carrier-catalog\/(carriers|statuses|fee-components)$/, (route) =>
    route.fulfill({ status: 200, json: { data: [], meta: { correlation_id: 'corr-other' } } })
  );
  await page.route('**/api/v1/carrier-accounts', (route) =>
    route.fulfill({
      status: 200,
      json: { data: ACCOUNTS_LIST, meta: { correlation_id: 'corr-list', page: 1, page_size: 50 } },
    })
  );
  await page.route('**/api/v1/carrier-health?*', (route) =>
    route.fulfill({
      status: 200,
      json: { data: [], meta: { correlation_id: 'corr-health' } },
    })
  );
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({
      status: h.meReply.status,
      headers: h.meReply.headers,
      json: h.meReply.json,
    })
  );
  await page.route('**/api/v1/carrier-accounts/*/webhook-secret/*', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const parts = url.pathname.split('/');
    const op = parts[parts.length - 1] as 'reveal' | 'rotate';
    const accountId = parts[parts.length - 3];
    expect(req.method()).toBe('POST');
    h.sent.push({
      accountId,
      op,
      auth: req.headers().authorization,
      contentType: req.headers()['content-type'],
      idempotencyKey: req.headers()['idempotency-key'],
      body: req.postData(),
    });
    const queue = op === 'reveal' ? h.reveals : h.rotates;
    const next = queue.shift();
    const reply =
      typeof next === 'function' ? await next() : (next ?? makeErrorReply(500, 'UNEXPECTED'));
    return route.fulfill({
      status: reply.status,
      headers: reply.headers,
      json: reply.json,
    });
  });

  return h;
}

async function mountSettingsPage(page: Page, token = 'tok-owner-1') {
  await page.goto(`${ORIGIN}/settings/carriers`);
  await page.evaluate(
    ({ shopId, tok, userId, expectedCopy }) => {
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: userId, role: 'OWNER', full_name: 'Chủ Cửa Hàng Tổng Hợp' })
      );
      localStorage.setItem(
        'shipde_merchant',
        JSON.stringify({ id: shopId, name: 'Cửa hàng Mẫu Minh Khai' })
      );
      localStorage.setItem('shipde_token', tok);
      // Synthetic clipboard capture so Copy tests work deterministically in headless Chromium.
      const copyChecks: boolean[] = [];
      (window as unknown as { __copyChecks: boolean[] }).__copyChecks = copyChecks;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copyChecks.push(text === expectedCopy);
          },
        },
      });
    },
    { shopId: SHOP_A, tok: token, userId: USER_OWNER, expectedCopy: SYNTHETIC_V1 }
  );
  await renderSettingsPage(page);
  await expect(page.getByTestId(`carrier-account-${ACC_ACTIVE}`)).toBeVisible();
}

async function openAccountControls(page: Page) {
  for (const account of ACCOUNTS_LIST) {
    await page.getByRole('button', { name: `Quản lý ${account.alias}`, exact: true }).click();
  }
}

async function renderSettingsPage(page: Page) {
  const { pageScript, css } = await (assets ??= buildAssets());
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: pageScript });
  await page.evaluate(() => (window as unknown as { mountSettings: () => void }).mountSettings());
  await openAccountControls(page);
}

async function mountSwitchHarness(page: Page) {
  const { switchScript, css } = await (assets ??= buildAssets());
  await page.goto(`${ORIGIN}/settings/carriers`);
  await page.evaluate((shop) => {
    localStorage.setItem('shipde_token', 'tok-session-1');
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: shop }));
  }, SHOP_A);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: switchScript });
  await page.evaluate(() =>
    (window as unknown as { mountSwitchHarness: () => void }).mountSwitchHarness()
  );
  await expect(page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`)).toBeVisible();
}

async function assertNoSecretPersisted(page: Page) {
  if (!page.url().startsWith(ORIGIN)) return;
  const leaked = await page.evaluate(
    (values) => {
      const stored = JSON.stringify({ ...localStorage, ...sessionStorage });
      return values.some((s) => stored.includes(s) || location.href.includes(s));
    },
    [SYNTHETIC_V1, SYNTHETIC_V2, SYNTHETIC_V3]
  );
  expect(leaked).toBe(false);
}

test.afterEach(async ({ page }) => {
  expect(harnessByPage.get(page)?.problems ?? []).toEqual([]);
  await assertNoSecretPersisted(page);
});

if (preview && process.env.TRK01_SHOTS) {
  const output = process.env.TRK01_SHOTS;
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    test(`production masked states at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const h = await setupRoutes(page);
      h.rotates.push(makeSecretReply('rotate', ACC_ACTIVE, {}, 'demo-rotation'));
      h.allowedStatuses.push(403);
      h.reveals.push(makeErrorReply(403, 'MFA_FRESH_AUTH_REQUIRED', 'demo-mfa'));
      await page.addInitScript(
        ({ user, shop }) => {
          if (sessionStorage.getItem('demo-initialized')) return;
          sessionStorage.setItem('demo-initialized', '1');
          localStorage.setItem(
            'shipde_user',
            JSON.stringify({ id: user, role: 'OWNER', full_name: 'Chủ cửa hàng DEMO' })
          );
          localStorage.setItem(
            'shipde_merchant',
            JSON.stringify({ id: shop, name: 'Cửa hàng mô phỏng' })
          );
          localStorage.setItem('shipde_token', 'synthetic-preview-session');
        },
        { user: USER_OWNER, shop: SHOP_A }
      );
      const response = await page.goto(`${ORIGIN}/settings/carriers`);
      expect(response?.status()).toBe(200);
      expect(await page.locator('script[src*="/_next/static/"]').count()).toBeGreaterThan(0);
      await openAccountControls(page);
      const opener = page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`);
      await opener.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      const capture = async (state: string) => {
        await expect(dialog.getByRole('heading', { name: /DEMO/ })).toBeVisible();
        expect(await page.getByTestId('webhook-secret-revealed-value').count()).toBe(0);
        expect(
          await page.evaluate(() =>
            /[a-f\d]{64}|synthetic-preview-session|trk01-wh-rot-|Bearer\s/i.test(
              document.body.innerText
            )
          )
        ).toBe(false);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(
          0
        );
        expect(
          await dialog.evaluate((el) => {
            const panel = el.firstElementChild!;
            return panel.scrollWidth <= panel.clientWidth;
          })
        ).toBe(true);
        mkdirSync(output, { recursive: true });
        await page.screenshot({
          path: resolve(output, `${width}x${height}-${state}.png`),
          mask: [
            page.getByTestId('webhook-secret-revealed-value'),
            page.locator('input[type=password]'),
          ],
          animations: 'disabled',
        });
      };
      await expect(dialog.getByTestId('webhook-secret-masked-value')).toBeVisible();
      await capture('masked');
      const rotate = dialog.getByTestId('webhook-secret-open-rotate-btn');
      await rotate.press('Enter');
      await expect(
        dialog.getByRole('heading', { name: 'Xác nhận xoay bí mật webhook' })
      ).toBeFocused();
      await dialog.getByRole('button', { name: 'Huỷ xoay' }).press('Enter');
      await expect(rotate).toBeFocused();
      await rotate.press('Enter');
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: '0 giây (ngắt ngay)' })).toBeFocused();
      const overlap = dialog.getByLabel('Thời gian chuyển tiếp khóa cũ (giây)');
      await overlap.fill('90000');
      await overlap.press('Enter');
      await expect(overlap).toBeFocused();
      await expect(overlap).toHaveAttribute('aria-invalid', 'true');
      await dialog.getByRole('button', { name: '0 giây (ngắt ngay)' }).press('Enter');
      await expect(overlap).toHaveAccessibleDescription(/Khóa cũ sẽ hết hiệu lực ngay/);
      await capture('cutoff');
      await dialog.getByRole('button', { name: '1 giờ', exact: true }).press('Enter');
      await overlap.press('Enter');
      const ack = dialog.getByRole('checkbox');
      await expect(ack).toBeFocused();
      await expect(ack).toHaveAccessibleDescription(/Hãy xác nhận/);
      expect(h.sent.length).toBe(0);
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'Huỷ xoay' })).toBeFocused();
      await page.keyboard.press('Tab');
      const submit = dialog.getByTestId('webhook-secret-rotate-submit');
      await expect(submit).toBeFocused();
      await expect(submit).toHaveCSS('outline-style', 'solid');
      await expect(submit).toBeInViewport({ ratio: 1 });
      await capture('confirm');
      await page.keyboard.press('Enter');
      await expect(dialog.getByTestId('webhook-secret-rotate-success')).toContainText(
        'demo-rotation'
      );
      await expect(dialog.getByTestId('webhook-secret-masked-value')).toBeVisible();
      await capture('success');
      await dialog.getByTestId('webhook-secret-clear-btn').click();
      await dialog.getByTestId('webhook-secret-reveal-btn').click();
      await expect(dialog.getByTestId('webhook-secret-error-fresh_mfa')).toContainText('demo-mfa');
      const recovery = dialog.getByRole('link', { name: 'Đăng nhập lại với xác thực hai yếu tố' });
      await expect(recovery).toBeFocused();
      await capture('mfa');
      await page.route(`${ORIGIN}/auth/login`, (route) =>
        route.fulfill({
          json: {
            data: { status: 'MFA_REQUIRED', challenge_id: 'synthetic-challenge', expires_in: 120 },
          },
        })
      );
      await page.keyboard.press('Enter');
      await page.locator('input[autocomplete="username"]').fill('owner@example.invalid');
      await page.locator('input[autocomplete="current-password"]').fill('synthetic-demo-only');
      await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
      await expect(page.getByTestId('mfa-challenge-form')).toBeVisible();
      expect(h.sent.map((call) => call.op)).toEqual(['rotate', 'reveal']);
    });
  }
}

test('AC-TRK-01-07 masked pre-reveal, deliberate reveal, silent copy, hide, keyboard focus trap and axe-core', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const h = await setupRoutes(page);
  h.reveals.push(makeSecretReply('reveal', ACC_ACTIVE, {}, 'corr-rev-1'));
  await mountSettingsPage(page);

  // Active & testing rows expose the button; REVOKED and DRAFT rows stay blocked without buttons.
  const openBtn = page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`);
  await expect(openBtn).toBeVisible();
  await expect(page.getByTestId(`webhook-secret-open-${ACC_SECOND}`)).toBeVisible();
  await expect(page.getByTestId(`webhook-secret-blocked-${ACC_REVOKED}`)).toContainText(
    'đã thu hồi'
  );
  await expect(page.getByTestId(`webhook-secret-blocked-${ACC_DRAFT}`)).toContainText(
    'chưa hoàn tất'
  );

  // Open via keyboard; secret starts masked and NO network request fires on open.
  await openBtn.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByTestId('webhook-secret-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('webhook-secret-masked-value')).toBeVisible();
  expect(h.sent.length).toBe(0);

  // Accessibility + 0px horizontal overflow on masked dialog.
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    []
  );
  const overflowDesktop = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflowDesktop).toBeLessThanOrEqual(0);

  // Focus trap stays inside dialog on Tab / Shift+Tab.
  await page.keyboard.press('Tab');
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);

  // Deliberate reveal sends body-free POST /reveal and renders synthetic hex value.
  await dialog.getByTestId('webhook-secret-reveal-btn').click();
  await expect
    .poll(
      async () =>
        (await dialog.getByTestId('webhook-secret-revealed-value').textContent()) === SYNTHETIC_V1
    )
    .toBe(true);
  const reference = dialog
    .getByTestId('webhook-secret-panel')
    .getByText('corr-rev-1', { exact: true });
  await expect(reference).toBeHidden();
  await dialog
    .getByTestId('webhook-secret-panel')
    .getByText('Chi tiết kỹ thuật', { exact: true })
    .click();
  await expect(reference).toBeVisible();
  expect(h.sent[0]?.auth === 'Bearer tok-owner-1').toBe(true);
  expect(h.sent.map(({ auth: _auth, ...call }) => call)).toEqual([
    {
      accountId: ACC_ACTIVE,
      op: 'reveal',
      contentType: undefined,
      idempotencyKey: undefined,
      body: null,
    },
  ]);

  // Explicit Copy writes secret to clipboard but status NEVER reports the copied value.
  await dialog.getByTestId('webhook-secret-copy-btn').click();
  const copyStatus = dialog.getByTestId('webhook-secret-copy-status');
  await expect
    .poll(
      async () =>
        (await copyStatus.textContent()) === 'Đã sao chép bí mật webhook vào khay nhớ tạm.'
    )
    .toBe(true);
  expect((await copyStatus.textContent())?.includes(SYNTHETIC_V1.slice(0, 8))).toBe(false);
  const checks = await page.evaluate(
    () => (window as unknown as { __copyChecks: boolean[] }).__copyChecks
  );
  expect(checks).toEqual([true]);

  const callback = dialog.getByRole('region', { name: 'Cấu hình callback GHN' });
  const details = callback.getByText('Chi tiết kỹ thuật', { exact: true });
  const value = `Bearer v1.${createHmac('sha256', Buffer.from(SYNTHETIC_V1, 'hex'))
    .update('shipde:ghn:native-status-callback:v1')
    .digest('hex')}`;
  const callbackUrl = `${ORIGIN}/api/v1/carrier-webhooks/ghn/${ACC_ACTIVE}`;
  await expect(callback.getByText(callbackUrl, { exact: true })).toHaveCount(0);
  await details.click();
  await expect(callback.getByText('Authorization', { exact: true })).toBeVisible();
  await expect(callback.getByText(callbackUrl, { exact: true })).toHaveCount(0);
  await expect(callback.getByText(value, { exact: true })).toHaveCount(0);
  await callback.getByRole('button', { name: 'Hiện cấu hình callback' }).click();
  await expect(callback.getByText(callbackUrl, { exact: true })).toBeVisible();
  await expect(callback.getByText(value, { exact: true })).toBeVisible();
  await page.evaluate(
    (expected) => {
      const copyMatches: boolean[] = [];
      Object.assign(window, { __callbackCopyMatches: copyMatches });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) =>
            copyMatches.push(text === expected[copyMatches.length]),
        },
      });
    },
    [callbackUrl, 'Authorization', value]
  );
  for (const label of ['URL callback', 'Tên tiêu đề', 'Giá trị xác thực']) {
    await callback.getByRole('button', { name: `Sao chép ${label}`, exact: true }).click();
  }
  expect(await page.evaluate(() => Reflect.get(window, '__callbackCopyMatches'))).toEqual([
    true,
    true,
    true,
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await callback.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    []
  );
  await details.click();
  await expect(callback.getByRole('button', { name: 'Ẩn cấu hình callback' })).toHaveCount(0);
  await details.click();
  await expect(callback.getByRole('button', { name: 'Hiện cấu hình callback' })).toBeVisible();
  await expect(callback.getByText(value, { exact: true })).toHaveCount(0);
  expect(h.sent).toHaveLength(1);

  // Hide removes secret from DOM immediately; Escape closes and returns focus to opener.
  await dialog.getByTestId('webhook-secret-toggle-visibility-btn').click();
  await expect(dialog.getByTestId('webhook-secret-masked-value')).toBeVisible();
  expect((await page.locator('body').innerText()).includes(SYNTHETIC_V1)).toBe(false);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(openBtn).toBeFocused();

  // Reopening proves secret was ephemeral in memory (back to pre-reveal masked state).
  await openBtn.click();
  await expect(dialog.getByTestId('webhook-secret-reveal-btn')).toBeVisible();
  await expect(callback).toHaveCount(0);
  expect((await page.locator('body').innerText()).includes(SYNTHETIC_V1)).toBe(false);
  await page.keyboard.press('Escape');
  h.reveals.push(makeSecretReply('reveal', ACC_SECOND));
  await page.getByTestId(`webhook-secret-open-${ACC_SECOND}`).click();
  await dialog.getByTestId('webhook-secret-reveal-btn').click();
  await expect(dialog.getByTestId('webhook-secret-revealed-value')).toBeVisible();
  await expect(callback).toHaveCount(0);
});

test('AC-TRK-01-07 rotation validates overlap 0..86400, confirms bounded overlap and keeps post-rotate secret masked on 390px mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const h = await setupRoutes(page);
  h.rotates.push(
    makeSecretReply(
      'rotate',
      ACC_ACTIVE,
      {
        key_version: 2,
        signature_prefix: 'v2',
        secret: SYNTHETIC_V2,
        previous_key_version: 1,
        previous_expires_at: '2026-12-06T09:00:00.000Z',
        rotated_at: '2026-12-06T08:00:00.000Z',
      },
      'corr-rot-2'
    ),
    makeSecretReply(
      'rotate',
      ACC_ACTIVE,
      {
        key_version: 3,
        signature_prefix: 'v3',
        secret: SYNTHETIC_V3,
        previous_key_version: null,
        previous_expires_at: null,
        rotated_at: '2026-12-06T08:05:00.000Z',
      },
      'corr-rot-3'
    )
  );
  await mountSettingsPage(page);

  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  const dialog = page.getByTestId('webhook-secret-dialog');
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();

  // Submit disabled until explicit confirmation checked.
  const submitBtn = dialog.getByTestId('webhook-secret-rotate-submit');
  await expect(submitBtn).toBeDisabled();

  // Invalid overlap focuses input and sends zero requests.
  const overlapInput = dialog.getByLabel('Thời gian chuyển tiếp khóa cũ (giây)');
  await overlapInput.fill('90000');
  await dialog.getByTestId('webhook-secret-rotate-ack').check();
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();
  await expect(overlapInput).toBeFocused();
  await expect(dialog.locator('#webhook-overlap-error')).toContainText('0 đến 86.400');
  expect(h.sent.length).toBe(0);

  // Axe-core + mobile 390px overflow check on rotation confirmation form.
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    []
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0);

  // Valid 3600s preset rotates and renders safe masked success state.
  await dialog.getByRole('button', { name: '1 giờ', exact: true }).click();
  await submitBtn.click();

  const success = dialog.getByTestId('webhook-secret-rotate-success');
  await expect(success).toContainText('Đã xoay bí mật webhook sang phiên bản v2');
  await expect(success).toContainText('Khóa cũ v1 vẫn được chấp nhận đến');
  await expect(success).toContainText('corr-rot-2');
  await expect(dialog.getByRole('region', { name: 'Cấu hình callback GHN' })).toHaveCount(0);
  // Post-rotate secret stays MASKED until deliberate reveal!
  await expect(dialog.getByTestId('webhook-secret-masked-value')).toBeVisible();
  expect((await page.locator('body').innerText()).includes(SYNTHETIC_V2)).toBe(false);
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    []
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0);

  // Immediate cutoff (0 seconds) rotates cleanly with no previous-key overlap.
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await dialog.getByRole('button', { name: '0 giây (ngắt ngay)' }).click();
  await dialog.getByTestId('webhook-secret-rotate-ack').check();
  await dialog.getByTestId('webhook-secret-rotate-submit').click();
  await expect(dialog.getByTestId('webhook-secret-rotate-success')).toContainText('v3');
  await expect(dialog.getByTestId('webhook-secret-rotate-success')).toContainText(
    'Không còn khóa cũ trong thời gian chuyển tiếp'
  );
  expect((await page.locator('body').innerText()).includes(SYNTHETIC_V3)).toBe(false);

  expect(h.sent.length).toBe(2);
  expect(h.sent[0].body).toBe(JSON.stringify({ overlap_seconds: 3600 }));
  expect(h.sent[1].body).toBe(JSON.stringify({ overlap_seconds: 0 }));
  expect(/^[\x21-\x7e]{16,128}$/.test(h.sent[0].idempotencyKey ?? '')).toBe(true);
  expect(h.sent[1].idempotencyKey !== h.sent[0].idempotencyKey).toBe(true);
});

function stubLostRotation(h: HarnessState) {
  h.allowedStatuses.push(503);
  let version = 1;
  let previousVersion: number | null = null;
  let previousExpiry: string | null = null;
  const receipts = new Map<string, { body: string; reply: StubReply }>();
  const commit = async () => {
    const { accountId, idempotencyKey, body } = h.sent.at(-1)!;
    expect(accountId).toBe(ACC_ACTIVE);
    if (!idempotencyKey || !body) throw new Error('Missing rotate request');
    const receipt = receipts.get(idempotencyKey);
    if (receipt) {
      expect(body).toBe(receipt.body);
      return receipt.reply;
    }
    const overlap = (JSON.parse(body) as { overlap_seconds: number }).overlap_seconds;
    const now = Date.parse('2026-12-06T08:00:00.000Z') + (version - 1) * 60_000;
    previousVersion = version;
    previousExpiry = new Date(now + overlap * 1000).toISOString();
    version += 1;
    const reply = makeSecretReply(
      'rotate',
      accountId,
      {
        key_version: version,
        signature_prefix: `v${version}`,
        secret: version === 2 ? SYNTHETIC_V2 : SYNTHETIC_V3,
        previous_key_version: previousVersion,
        previous_expires_at: previousExpiry,
        rotated_at: new Date(now).toISOString(),
      },
      'corr-rot-ok'
    );
    receipts.set(idempotencyKey, { body, reply });
    return version === 2 ? makeErrorReply(503, 'SERVICE_UNAVAILABLE', 'corr-rot-503') : reply;
  };
  h.rotates.push(commit, commit);
  return () => ({ version, previousVersion, previousExpiry });
}

const ORIGINAL_ROTATION = {
  version: 2,
  previousVersion: 1,
  previousExpiry: '2026-12-06T09:00:00.000Z',
};

test('AC-TRK-01-07 reconciles committed rotation after close, account switch and remount without shortening overlap', async ({
  page,
}) => {
  const h = await setupRoutes(page);
  const rotationState = stubLostRotation(h);
  await mountSwitchHarness(page);

  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  const dialog = page.getByTestId('webhook-secret-dialog');
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await dialog.getByTestId('webhook-secret-rotate-ack').check();
  await dialog.getByTestId('webhook-secret-rotate-submit').click();

  const errBox = dialog.getByTestId('webhook-secret-error-unknown');
  await expect(errBox).toContainText('Chưa xác nhận được kết quả xoay bí mật');
  await expect(errBox).toContainText('corr-rot-503');
  await expect(errBox).not.toContainText(BACKEND_DIAGNOSTIC);
  await expect(dialog.getByLabel('Thời gian chuyển tiếp khóa cũ (giây)')).toHaveAttribute(
    'readonly',
    ''
  );
  await expect(dialog.getByTestId('webhook-secret-rotate-submit')).toHaveText(
    'Gửi lại yêu cầu xoay'
  );
  await expect(dialog.getByRole('button', { name: 'Huỷ xoay' })).toBeDisabled();

  expect(rotationState()).toEqual(ORIGINAL_ROTATION);
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  await expect(dialog.getByTestId('webhook-secret-masked-value')).toBeVisible();
  await page.getByTestId('switch-account').evaluate((el: HTMLButtonElement) => el.click());
  await expect(dialog).toHaveCount(0);
  await page.getByTestId(`webhook-secret-open-${ACC_SECOND}`).click();
  await expect(dialog.getByTestId('webhook-secret-error-unknown')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await page.getByTestId('switch-account').click();
  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  await page.getByTestId('remount-action').evaluate((el: HTMLButtonElement) => el.click());
  await expect(dialog).toHaveCount(0);

  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  await expect(dialog.getByTestId('webhook-secret-masked-value')).toBeVisible();
  expect(h.sent.length).toBe(1);
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  const ack = dialog.getByTestId('webhook-secret-rotate-ack');
  // On the original implementation this confirms a new mutation and replaces v1 before expiry.
  if (await ack.isEnabled()) await ack.check();
  await dialog.getByTestId('webhook-secret-rotate-submit').click();
  await expect(dialog.getByTestId('webhook-secret-rotate-success')).toBeVisible();
  expect(rotationState()).toEqual(ORIGINAL_ROTATION);
  expect(h.sent.length).toBe(2);
  expect(isDeepStrictEqual(h.sent[1], h.sent[0])).toBe(true);
  await expect(dialog.getByTestId('webhook-secret-revealed-value')).toHaveCount(0);
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await expect(ack).not.toBeChecked();
  await expect(ack).toBeEnabled();
  await expect(dialog.getByTestId('webhook-secret-rotate-submit')).toBeDisabled();
  expect(h.sent.length).toBe(2);
});

test('AC-TRK-01-07 full reload reconciles the committed rotation without shortening overlap', async ({
  page,
}) => {
  const h = await setupRoutes(page);
  const rotationState = stubLostRotation(h);
  if (preview) {
    await page.addInitScript(
      ({ shop, user }) => {
        localStorage.setItem('shipde_user', JSON.stringify({ id: user, role: 'OWNER' }));
        localStorage.setItem('shipde_merchant', JSON.stringify({ id: shop, name: 'DEMO' }));
        localStorage.setItem('shipde_token', 'tok-owner-1');
      },
      { shop: SHOP_A, user: USER_OWNER }
    );
    await page.goto(`${ORIGIN}/settings/carriers`);
    await openAccountControls(page);
  } else {
    await mountSettingsPage(page);
  }

  const openAccount = page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`);
  const dialog = page.getByTestId('webhook-secret-dialog');
  const openRotate = dialog.getByTestId('webhook-secret-open-rotate-btn');
  const ack = dialog.getByTestId('webhook-secret-rotate-ack');
  const submit = dialog.getByTestId('webhook-secret-rotate-submit');
  await openAccount.click();
  await openRotate.click();
  await ack.check();
  await submit.click();
  await expect(dialog.getByTestId('webhook-secret-error-unknown')).toBeVisible();
  expect(rotationState()).toEqual(ORIGINAL_ROTATION);
  expect(h.sent.length).toBe(1);

  await page.evaluate(() => Object.assign(window, { beforeWebhookReload: true }));
  await page.reload();
  expect(await page.evaluate(() => 'beforeWebhookReload' in window)).toBe(false);
  if (preview) await openAccountControls(page);
  else await renderSettingsPage(page);
  await expect(dialog).toHaveCount(0);
  await page.getByTestId(`webhook-secret-open-${ACC_SECOND}`).click();
  await expect(dialog.getByTestId('webhook-secret-error-unknown')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await openAccount.click();
  await expect(dialog.getByTestId('webhook-secret-revealed-value')).toHaveCount(0);
  await openRotate.click();
  expect(h.sent.length).toBe(1);
  // Before the fix a fresh confirmation sends a second mutation instead of replaying v2.
  if (await ack.isEnabled()) await ack.check();
  await submit.click();
  await expect(dialog.getByTestId('webhook-secret-rotate-success')).toBeVisible();
  expect(rotationState()).toEqual(ORIGINAL_ROTATION);
  expect(h.sent.length).toBe(2);
  expect(isDeepStrictEqual(h.sent[1], h.sent[0])).toBe(true);
  await expect(dialog.getByTestId('webhook-secret-revealed-value')).toHaveCount(0);

  await page.reload();
  if (preview) await openAccountControls(page);
  else await renderSettingsPage(page);
  await openAccount.click();
  await openRotate.click();
  await expect(ack).toBeEnabled();
  await expect(ack).not.toBeChecked();
  await expect(submit).toBeDisabled();
  expect(h.sent.length).toBe(2);
});

test('AC-TRK-01-07 a pending replay requires fresh MFA and sign-out ends its session scope', async ({
  page,
}) => {
  const h = await setupRoutes(page);
  const rotationState = stubLostRotation(h);
  h.allowedStatuses.push(403);
  h.rotates[1] = makeErrorReply(403, 'MFA_FRESH_AUTH_REQUIRED');
  await mountSettingsPage(page);

  const openAccount = page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`);
  const dialog = page.getByTestId('webhook-secret-dialog');
  const submit = dialog.getByTestId('webhook-secret-rotate-submit');
  await openAccount.click();
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await dialog.getByTestId('webhook-secret-rotate-ack').check();
  await submit.click();
  await expect(dialog.getByTestId('webhook-secret-error-unknown')).toBeVisible();
  expect(h.sent.length).toBe(1);
  const persistedFields = await page.evaluate(() => {
    const raw = sessionStorage.getItem('shipde.webhook-rotation.v1');
    const record = raw ? JSON.parse(raw) : null;
    return {
      scopeFields: Object.keys(record ?? {}).sort(),
      commandFields: Object.keys(record?.commands?.[0] ?? {}).sort(),
      containsBearer: Boolean(raw?.includes(localStorage.getItem('shipde_token') ?? '')),
    };
  });
  expect(persistedFields).toEqual({
    scopeFields: ['commands', 'fingerprint'],
    commandFields: ['accountId', 'key', 'overlapSeconds', 'requestId'],
    containsBearer: false,
  });

  await submit.click();
  const mfaAlert = dialog.getByTestId('webhook-secret-error-fresh_mfa');
  await expect(mfaAlert).toBeVisible();
  await expect(submit).toBeDisabled();
  expect(h.sent.length).toBe(2);
  expect(isDeepStrictEqual(h.sent[1], h.sent[0])).toBe(true);
  expect(rotationState()).toEqual(ORIGINAL_ROTATION);

  await mfaAlert.getByRole('link', { name: 'Đăng nhập lại với xác thực hai yếu tố' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('shipde.webhook-rotation.v1')))
    .toBeNull();
  await mountSettingsPage(page, 'tok-owner-2');
  await openAccount.click();
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await expect(submit).toHaveText('Xác nhận xoay bí mật');
  await expect(submit).toBeDisabled();
  expect(h.sent.length).toBe(2);
});

test('AC-TRK-01-07 MFA denial routes into existing MFA flow without auto-replay; 403 FORBIDDEN locks all rows; custom-role OWNER denied live', async ({
  page,
}) => {
  const h = await setupRoutes(page);
  h.allowedStatuses.push(403);
  h.reveals.push(makeErrorReply(403, 'MFA_FRESH_AUTH_REQUIRED', 'corr-mfa-403'));
  await mountSettingsPage(page);

  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  const dialog = page.getByTestId('webhook-secret-dialog');
  await dialog.getByTestId('webhook-secret-reveal-btn').click();

  const mfaAlert = dialog.getByTestId('webhook-secret-error-fresh_mfa');
  await expect(mfaAlert).toContainText('xác thực hai yếu tố (MFA) gần đây');
  await expect(mfaAlert).toContainText('corr-mfa-403');
  await expect(dialog.getByRole('region', { name: 'Cấu hình callback GHN' })).toHaveCount(0);
  await expect(mfaAlert).not.toContainText(BACKEND_DIAGNOSTIC);
  await expect(dialog.getByTestId('webhook-secret-reveal-btn')).toBeDisabled();
  await expect(dialog.getByTestId('webhook-secret-open-rotate-btn')).toBeDisabled();
  await expect(mfaAlert.getByRole('link', { name: 'Cài đặt bảo mật MFA' })).toHaveAttribute(
    'href',
    '/settings/security'
  );
  await mfaAlert.getByRole('link', { name: 'Đăng nhập lại với xác thực hai yếu tố' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token') === null)).toBe(true);

  // Returning with a new session token MUST NOT auto-replay reveal or rotate.
  const sentBeforeRemount = h.sent.length;
  await mountSettingsPage(page, 'tok-owner-2');
  expect(h.sent.length).toBe(sentBeforeRemount);

  // Backend 403 FORBIDDEN keeps alert visible until close, then locks all rows for this token.
  h.reveals.push(makeErrorReply(403, 'FORBIDDEN', 'corr-forbid-403'));
  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  await dialog.getByTestId('webhook-secret-reveal-btn').click();
  await expect(dialog.getByTestId('webhook-secret-error-forbidden')).toContainText(
    'corr-forbid-403'
  );
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await expect(page.getByTestId(`webhook-secret-forbidden-${ACC_ACTIVE}`)).toBeVisible();
  await expect(page.getByTestId(`webhook-secret-forbidden-${ACC_SECOND}`)).toBeVisible();
  await expect(page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`)).toHaveCount(0);

  // Live /api/v1/me returning OWNER with a custom_role_id denies access before any secret request.
  h.meReply = makeMeReply({ role: 'OWNER', custom_role_id: CUSTOM_ROLE_ID });
  await mountSettingsPage(page, 'tok-custom-owner');
  await expect(page.getByTestId(`webhook-secret-forbidden-${ACC_ACTIVE}`)).toBeVisible();
  await expect(page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`)).toHaveCount(0);
});

test('AC-TRK-01-07 concurrency, abort on close/session/account switch, and stale-response drop', async ({
  page,
}) => {
  const h = await setupRoutes(page);
  let releaseFirst = () => {};
  const firstGate = new Promise<void>((r) => {
    releaseFirst = r;
  });
  h.reveals.push(async () => {
    await firstGate;
    return makeSecretReply('reveal', ACC_ACTIVE, {}, 'corr-stale');
  });

  await mountSwitchHarness(page);

  // Open Account 1 and trigger reveal; double-click while in flight must only fire 1 request.
  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  const dialog = page.getByTestId('webhook-secret-dialog');
  const revealBtn = dialog.getByTestId('webhook-secret-reveal-btn');
  await revealBtn.click();
  await expect(revealBtn).toBeDisabled();
  await revealBtn.click({ force: true });
  expect(h.sent.length).toBe(1);

  // Switch session while reveal is still in flight -> dialog closes, request aborts, stale answer dropped.
  await page.getByTestId('switch-session').evaluate((el: HTMLButtonElement) => el.click());
  await expect(dialog).toHaveCount(0);
  releaseFirst();
  await page.waitForTimeout(100);
  expect((await page.locator('body').innerText()).includes(SYNTHETIC_V1)).toBe(false);
  // No automatic replay on the new session.
  expect(h.sent.length).toBe(1);

  // Switch accounts with a rotation in flight, before the browser can establish its outcome.
  let releaseRot = () => {};
  const rotGate = new Promise<void>((r) => {
    releaseRot = r;
  });
  h.rotates.push(async () => {
    await rotGate;
    return makeSecretReply('rotate', ACC_ACTIVE, {}, 'corr-stale-rot');
  });
  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await dialog.getByTestId('webhook-secret-rotate-ack').check();
  await dialog.getByTestId('webhook-secret-rotate-submit').click();
  expect(h.sent.length).toBe(2);

  await page.getByTestId('switch-account').evaluate((el: HTMLButtonElement) => el.click());
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId(`webhook-secret-open-${ACC_SECOND}`)).toBeVisible();
  releaseRot();
  await page.waitForTimeout(100);
  expect((await page.locator('body').innerText()).includes(SYNTHETIC_V2)).toBe(false);
  expect(h.sent.length).toBe(2);

  await page.getByTestId('switch-account').click();
  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await expect(dialog.getByTestId('webhook-secret-rotate-submit')).toHaveText(
    'Gửi lại yêu cầu xoay'
  );
  await expect(dialog.getByTestId('webhook-secret-rotate-ack')).toBeDisabled();
  expect(h.sent.length).toBe(2);
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await page.getByTestId('switch-account').click();

  // Switch shop scope while Account 2 dialog is open -> closes immediately and blocks cross-shop account.
  await page.getByTestId(`webhook-secret-open-${ACC_SECOND}`).click();
  await expect(dialog).toBeVisible();
  await page.getByTestId('switch-shop').evaluate((el: HTMLButtonElement) => el.click());
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId(`webhook-secret-blocked-${ACC_SECOND}`)).toBeVisible();
});

test('AC-TRK-01-07 handles 409 state/idempotency conflicts and 404 not found without keeping stale retry keys', async ({
  page,
}) => {
  const h = await setupRoutes(page);
  h.allowedStatuses.push(404, 409);
  h.rotates.push(
    makeErrorReply(409, 'IDEMPOTENCY_CONFLICT', 'corr-409-key'),
    makeErrorReply(409, 'CARRIER_ACCOUNT_STATE_CONFLICT', 'corr-409-state'),
    makeErrorReply(404, 'CARRIER_ACCOUNT_NOT_FOUND', 'corr-404-missing')
  );
  await mountSettingsPage(page);

  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  const dialog = page.getByTestId('webhook-secret-dialog');
  await dialog.getByTestId('webhook-secret-open-rotate-btn').click();
  await dialog.getByTestId('webhook-secret-rotate-ack').check();

  await dialog.getByTestId('webhook-secret-rotate-submit').click();
  await expect(dialog.getByTestId('webhook-secret-error-key_conflict')).toContainText(
    'corr-409-key'
  );
  await expect(dialog.getByTestId('webhook-secret-rotate-submit')).toHaveText(
    'Xác nhận xoay bí mật'
  );

  await dialog.getByTestId('webhook-secret-rotate-submit').click();
  await expect(dialog.getByTestId('webhook-secret-error-state_conflict')).toContainText(
    'corr-409-state'
  );

  await dialog.getByTestId('webhook-secret-rotate-submit').click();
  await expect(dialog.getByTestId('webhook-secret-error-not_found')).toContainText(
    'corr-404-missing'
  );

  // Each definite rejection ended the frozen command so every retry generated a fresh Idempotency-Key.
  expect(new Set(h.sent.map((call) => call.idempotencyKey)).size).toBe(3);
});

test('a session replaced in another tab drops the open dialog and late authorization denial', async ({
  page,
}) => {
  const h = await setupRoutes(page);
  h.allowedStatuses.push(403);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.reveals.push(async () => {
    await gate;
    return makeErrorReply(403, 'FORBIDDEN');
  });
  await mountSettingsPage(page);
  await page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`).click();
  await page.getByTestId('webhook-secret-reveal-btn').click();
  await expect.poll(() => h.sent.length).toBe(1);
  await page.evaluate(() => {
    const key = 'shipde_token';
    const oldValue = localStorage.getItem(key);
    const newValue = 'synthetic-replacement-session';
    localStorage.setItem(key, newValue);
    dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));
  });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  release();
  await expect(page.getByTestId(`webhook-secret-open-${ACC_ACTIVE}`)).toHaveCount(0);
  expect(
    (await page.evaluate(() => localStorage.getItem('shipde_token'))) ===
      'synthetic-replacement-session'
  ).toBe(true);
  expect(h.sent.length).toBe(1);
});
