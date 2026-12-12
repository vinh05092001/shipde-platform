import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, type Request } from '@playwright/test';

// FEAT-CAR-02 Slice B (AC-CAR-02-13/14). Controlled transport fixtures: page.route plays the A1
// carrier-account API, so real React effects, DOM events and response decoding run in Chromium
// on the app's compiled stylesheet.
export const ORIGIN = 'http://accounts.test';
export const SHOP = '0f8fad5b-d9cb-469f-a165-70867728950e';
export const SECRET = 'ghn-secret-token-9f2c';
let assets: Promise<{ script: string; css: string }> | null = null;

async function build() {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Settings from './src/app/settings/carriers/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountSettings = () => createRoot(document.getElementById('root'))
          .render(<AuthProvider><Settings /></AuthProvider>);`,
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
  return { script: bundle.outputFiles[0].text as string, css: await carrierFixtureCss() };
}

export async function carrierFixtureCss() {
  const require = createRequire(resolve('package.json'));
  // The app stylesheet (Tailwind + globals.css tokens) without the external font import.
  const tailwind = require('@tailwindcss/postcss');
  const postcss = require(
    createRequire(require.resolve('@tailwindcss/postcss')).resolve('postcss')
  );
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);\n/m, '');
  const css = await postcss([tailwind({ base: process.cwd() })]).process(source, { from });
  return css.css as string;
}

export type Reply = { status: number; body: unknown };
export interface Api {
  /** Committed accounts by Idempotency-Key; `id` is the A1 resource UUID. */
  accounts: {
    key: string;
    id: string;
    alias: string;
    permission_profile?: 'OBSERVE' | 'ACTION';
    status?: 'TESTING' | 'ACTIVE';
    credential_expires_at?: string | null;
    warehouse_id?: string | null;
  }[];
  posts: Request[];
  gets: number;
  /** Queued replies for POST; when empty the stub commits and returns 202. */
  next: (Reply | 'commit-then-503')[];
  list: Reply[];
  /** While set, POST replies wait for it (the request stays in flight). */
  gate: Promise<void> | null;
  problems: string[];
}
export const meta = { correlation_id: 'corr-car02-b' };
export const err = (status: number, code: string, extra = {}): Reply => ({
  status,
  body: { error: { code, message: 'server text never shown', retryable: false, ...extra }, meta },
});
/** A string body is sent as HTML, e.g. a proxy page that is not an A1 envelope. */
const fulfill = (route: Parameters<Parameters<Page['route']>[1]>[0], reply: Reply) =>
  typeof reply.body === 'string'
    ? route.fulfill({ status: reply.status, contentType: 'text/html', body: reply.body })
    : route.fulfill({ status: reply.status, json: reply.body });
const row = ({
  id,
  alias,
  permission_profile = 'OBSERVE',
  status = 'TESTING',
  credential_expires_at = null,
  warehouse_id = null,
}: Api['accounts'][number]) => ({
  id,
  alias,
  carrier_code: 'GHN',
  environment: 'sandbox',
  permission_profile,
  credential_expires_at,
  scope: { shop_id: SHOP, warehouse_id },
  status,
  health: 'UNKNOWN',
  created_at: '2026-12-02T00:00:00.000Z',
});

/** Loads the page fresh; `search` replays the current query string, as a reload would. */
export async function mount(page: Page, search = '') {
  const { script, css } = await (assets ??= build());
  await page.goto(`${ORIGIN}/settings/carriers${search}`);
  const session = {
    shipde_user: { id: 'u1', role: 'OWNER', full_name: 'Chủ shop' },
    shipde_merchant: { id: SHOP, name: 'Cửa hàng Hoa Mai' },
    shipde_token: 'session-fixture',
  };
  await page.evaluate((items) => {
    for (const [k, v] of Object.entries(items))
      localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
  }, session);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountSettings: () => void }).mountSettings());
}

export async function installApi(page: Page) {
  const api: Api = {
    accounts: [],
    posts: [],
    gets: 0,
    next: [],
    list: [],
    gate: null,
    problems: [],
  };
  // Runtime guard: page errors, console errors (non-2xx fetch logs aside) and foreign requests.
  page.on('pageerror', (e) => api.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      api.problems.push(`console.error: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) api.problems.push(`unexpected request: ${r.url()}`);
  });
  // A fetch the page cancels by navigating away (sign-out refetch, then "Đăng nhập lại") ends as
  // net::ERR_ABORTED even after the route fulfilled it; only a real transport failure is a problem.
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText !== 'net::ERR_ABORTED')
      api.problems.push(`request failed: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route('**/api/v1/**', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/v1/carrier-health**', (route) =>
    route.fulfill({ json: { data: [], meta } })
  );
  await page.route('**/carrier-catalog/carriers/GHN', (route) =>
    route.fulfill({ json: { data: { code: 'GHN', name: 'Giao Hàng Nhanh', services: [] } } })
  );
  await page.route('**/api/v1/carrier-accounts', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      api.gets += 1;
      const reply = api.list.shift();
      return reply
        ? fulfill(route, reply)
        : route.fulfill({
            json: { data: api.accounts.map(row), meta: { ...meta, page: 1, page_size: 50 } },
          });
    }
    api.posts.push(req);
    const reply = api.next.shift();
    if (api.gate) await api.gate;
    if (reply && reply !== 'commit-then-503') return fulfill(route, reply);
    const key = req.headers()['idempotency-key'];
    const body = req.postDataJSON();
    let account = api.accounts.find((a) => a.key === key);
    if (!account)
      api.accounts.push(
        (account = {
          key,
          id: randomUUID(),
          alias: body.alias,
          permission_profile: body.permission_profile,
        })
      );
    return reply
      ? fulfill(route, err(503, 'SERVICE_UNAVAILABLE'))
      : route.fulfill({
          status: 202,
          json: {
            data: { command_id: randomUUID(), resource_id: account.id, status: 'PENDING' },
            meta,
          },
        });
  });
  await mount(page);
  // Settle the first list load, so replies a test queues next go to its own mount, not this one.
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
  return api;
}

/** Holds POST replies until the returned function is called. */
export function holdPosts(api: Api) {
  let release = () => {};
  api.gate = new Promise<void>((r) => (release = r));
  return () => {
    api.gate = null;
    release();
  };
}

export const dialog = (page: Page) => page.getByRole('dialog', { name: 'Kết nối tài khoản hãng' });
export const connect = (page: Page) => page.getByRole('button', { name: 'Kết nối tài khoản hãng' });
export const submit = (page: Page) => page.getByRole('button', { name: 'Kết nối', exact: true });

export async function fill(page: Page, alias: string) {
  await page.getByLabel('Tên gợi nhớ').fill(alias);
  const sandbox = page.getByLabel('Thử nghiệm');
  if (!(await sandbox.isVisible())) await page.getByText('Nâng cao', { exact: true }).click();
  await sandbox.check();
  await page.getByLabel('Mã cửa hàng GHN').fill('885123');
  await page.getByLabel('API token GHN').fill(SECRET);
}

export async function expectSecretAbsent(page: Page) {
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain(SECRET);
  expect(page.url()).not.toContain(SECRET);
}

/** The local session is gone, so the sign-in screen cannot reuse a revoked token. */
export async function expectSignedOut(page: Page) {
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
}
