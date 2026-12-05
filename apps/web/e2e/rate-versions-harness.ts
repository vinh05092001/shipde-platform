import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { RateVersion } from '@shipde/contracts';

// FEAT-RATE-03 Slice B1: the real page, AuthProvider and fetch decoding run in Chromium; only the
// HTTP answers are stubbed through page.route. Specs act again only after the previous answer has
// rendered (D12).
export const ORIGIN = 'http://rates.test';
export const BASE = '/api/v1/rates/versions';
export const SECRET = 'internal detail: relation rate_contract_versions on db-host-7';
export const AUTHOR_ID = 'abcdef01-abcd-4abc-8abc-abcdefabcdef';
export const SUBMITTER_ID = 'fedcba98-fedc-4fed-8fed-fedcbafedcba';
/** The signed-in user; neither author nor submitter unless a spec says so. */
export const ME = '44444444-4444-4444-8444-444444444444';
export const VERSION_ID = '00000000-0000-4000-8000-000000000007';

export function rateVersion(over: Partial<RateVersion> = {}): RateVersion {
  return {
    id: VERSION_ID,
    carrier_account_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    service_code: 'GHN_STANDARD',
    version: 2,
    status: 'PENDING_REVIEW',
    effective_from: '2026-12-01',
    effective_to: null,
    source_reference: 'Hợp đồng GHN 2026, Phụ lục 1, điều 3',
    volumetric_divisor: 5000,
    weight_rounding_step_g: 500,
    vat_rate_bps: 800,
    prices_include_vat: false,
    vat_rounding: 'HALF_UP',
    zones: [
      {
        zone: 'INTRA_PROVINCE',
        brackets: [{ max_weight_g: 500, price_vnd: 16500 }],
        extra_step: null,
      },
    ] as unknown as RateVersion['zones'],
    created_by: AUTHOR_ID,
    created_at: '2026-12-02T03:00:00.000Z',
    submitted_by: SUBMITTER_ID,
    submitted_at: '2026-12-02T04:00:00.000Z',
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    ...over,
  };
}

export const one = (data: RateVersion, correlation = 'corr-version') => ({
  json: { data, meta: { correlation_id: correlation } },
});
export const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    meta: { correlation_id: `corr-${status}` },
  },
});

const roles = (...codes: string[]) => ({
  json: {
    data: {
      roles: [
        {
          id: 'role-accountant',
          code: 'ACCOUNTANT',
          is_system: true,
          permissions: ['reconciliation:view_contract_rates', ...codes].map((code) => ({ code })),
        },
      ],
    },
  },
});

let script: string;
export const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
export function allow(page: Page, ...statuses: number[]) {
  problems.get(page)!.allowed.push(...statuses);
}

/** Registers the bundle of one rates tab page (default: versions), runtime guard and session. */
export function registerRateVersionHarness(tab: 'versions' | 'simulator' = 'versions') {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/reconciliation/rates/${tab}/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountRateVersions = () => createRoot(document.getElementById('root')).render(
          <AuthProvider><Page /></AuthProvider>);`,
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

  test.beforeEach(async ({ page }) => {
    const state = { list: [] as string[], allowed: [] as number[], aborts: false };
    problems.set(page, state);
    page.on('pageerror', (e) => state.list.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
        state.list.push(`console: ${m.text()}`);
    });
    page.on('request', (r) => {
      if (new URL(r.url()).origin !== ORIGIN) state.list.push(`foreign: ${r.url()}`);
    });
    page.on('requestfailed', (r) => {
      if (!(state.aborts && r.failure()?.errorText === 'net::ERR_ABORTED'))
        state.list.push(`failed: ${r.url()}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400 && !state.allowed.includes(r.status()))
        state.list.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    await page.route(
      (url) => url.origin === ORIGIN && url.pathname === '/',
      (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="vi"><head><title>Biểu giá</title></head><body><div id="root"></div></body></html>',
        })
    );
    await page.route(`${ORIGIN}/api/v1/me`, (route) =>
      route.fulfill({ json: { data: { role: 'ACCOUNTANT', custom_role_id: null } } })
    );
    await page.route(`${ORIGIN}/api/v1/roles`, (route) => route.fulfill(roles()));
    await page.goto(`${ORIGIN}/`);
    await page.evaluate((me) => {
      localStorage.setItem('shipde_user', JSON.stringify({ id: me, full_name: 'Kế toán' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
      localStorage.setItem('shipde_token', 'session-token');
    }, ME);
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
  });
}

/** The role holds these permission codes besides the view grant (call before `mount`). */
export async function grant(page: Page, ...codes: string[]) {
  await page.route(`${ORIGIN}/api/v1/roles`, (route) => route.fulfill(roles(...codes)));
}

/** Signs in as `id` instead of ME (call before `mount`). */
export async function signInAs(page: Page, id: string) {
  await page.evaluate((user) => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: user, full_name: 'Người dùng' }));
  }, id);
}

/** Routes GET /rates/versions/{id}, mounts the page and returns the read count. */
export async function mount(page: Page, answer: (read: number, route: Route) => unknown) {
  let reads = 0;
  await page.route(new RegExp(`${BASE}/[^/?]+$`), async (route) => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    reads += 1;
    const reply = await answer(reads, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() =>
    (window as unknown as { mountRateVersions: () => void }).mountRateVersions()
  );
  return () => reads;
}

/** Routes POST /rates/versions/{id}/{action} and records each call with its JSON body. */
export async function serveReview(
  page: Page,
  answer: (action: string, body: unknown, route: Route) => unknown
) {
  const calls: { id: string; action: string; body: unknown }[] = [];
  await page.route(new RegExp(`${BASE}/[^/?]+/(submit|approve|reject)$`), async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    const [, id, action] = /versions\/([^/]+)\/(\w+)$/.exec(request.url())!;
    const body = request.postDataJSON() as unknown;
    calls.push({ id, action, body });
    const reply = await answer(action, body, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  return calls;
}

/** Types the id into the form and opens it. */
export async function openVersion(page: Page, id: string) {
  await page.getByLabel('Mã phiên bản biểu giá').fill(id);
  await page.getByRole('button', { name: 'Mở phiên bản' }).click();
}
