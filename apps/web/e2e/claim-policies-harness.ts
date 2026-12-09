import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { ClaimPolicy } from '@shipde/contracts';

// FEAT-CLP-01 Slice B1: the real page, AuthProvider and fetch decoding run in Chromium; only the
// HTTP answers are stubbed through page.route, so no app server or database is needed.
export const ORIGIN = 'http://claims.test';
export const LIST = '/api/v1/policies/claims';
export const SECRET = 'internal detail: relation claim_policy_versions on db-host-7';

export function policy(n: number, over: Partial<ClaimPolicy> = {}): ClaimPolicy {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    carrier_code: 'GHN',
    claim_category: 'DAMAGED',
    version: n,
    status: 'DRAFT',
    trigger_event: 'DELIVERED',
    deadline_days: 7,
    evidence_requirements: ['PACKING_VIDEO', 'DELIVERY_PROOF'],
    source_reference: 'Hợp đồng GHN 2026, Phụ lục 3, điều 5.2',
    effective_from: '2026-12-01',
    effective_to: null,
    created_by: '11111111-1111-4111-8111-111111111111',
    created_at: '2026-12-02T03:00:00.000Z',
    submitted_by: null,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    ...over,
  };
}

export const list = (data: ClaimPolicy[], page = 1, correlation = 'corr-list') => ({
  json: { data, meta: { correlation_id: correlation, page, page_size: 50 } },
});
export const failure = (status: number, code: string, meta = true) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    ...(meta ? { meta: { correlation_id: `corr-${status}` } } : {}),
  },
});

export const AUTHOR = 'reconciliation:author_rate_policy';
/** The /roles answer with the ACCOUNTANT system role holding `codes`. */
export const roles = (...codes: string[]) => ({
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
});

// Outside Next the page reads its address from the window (path and query).
const navigationStub = `export const usePathname = () => window.location.pathname;
  export const useSearchParams = () => new URLSearchParams(window.location.search);
  export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`;

let script: string;

// Fails a test on a page error, console error, foreign request, undeclared 4xx/5xx or a failed
// request other than an abort the test expects.
export const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
export function allow(page: Page, ...statuses: number[]) {
  problems.get(page)!.allowed.push(...statuses);
}

/** Registers the bundle, runtime guard and session for the calling spec file. */
export function registerClaimsHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/reconciliation/rates/claims/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountClaims = (at) => {
          if (at) window.history.replaceState(null, '', at);
          createRoot(document.getElementById('root')).render(<AuthProvider><Page /></AuthProvider>);
        };`,
        resolveDir: resolve(process.cwd()),
        loader: 'tsx',
      },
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
            stub.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: navigationStub }));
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
    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Chính sách khiếu nại</title></head><body><div id="root"></div></body></html>',
      })
    );
    // Slice B2 reads /me and /roles to decide whether to offer the create action; the default
    // role can read but not author, so the B1 specs see no create button.
    await page.route(`${ORIGIN}/api/v1/me`, (route) =>
      route.fulfill({ json: { data: { role: 'ACCOUNTANT', custom_role_id: null } } })
    );
    await page.route(`${ORIGIN}/api/v1/roles`, (route) => route.fulfill({ json: roles() }));
    await page.goto(`${ORIGIN}/`);
    await page.evaluate(() => {
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
      localStorage.setItem('shipde_token', 'session-token');
    });
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
  });
}

/**
 * Routes the list endpoint, mounts the page (at `at`, path and query, when given) and records every
 * query string it receives.
 */
export async function serve(page: Page, answer: (url: URL, route: Route) => unknown, at?: string) {
  const seen: URL[] = [];
  await page.route(`${ORIGIN}${LIST}*`, async (route) => {
    const url = new URL(route.request().url());
    seen.push(url);
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    const reply = await answer(url, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (path) => (window as unknown as { mountClaims: (at?: string) => void }).mountClaims(path),
    at
  );
  return seen;
}
