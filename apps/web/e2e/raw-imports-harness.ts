import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-IMP-01 Slice B1: the real data sources page, AuthProvider, AppShell and fetch decoding run
// in Chromium; only HTTP answers are stubbed through page.route, so no server or database is needed.
// localhost is a secure context, so Web Crypto runs as on the HTTPS site (D25).
export const ORIGIN = 'http://localhost:47318';
export const LIST = '/api/v1/raw-imports';
export const SECRET = 'internal detail: bucket raw-imports on store-host-3';
export const CHECKSUM = 'ab'.repeat(32);

export const record = (n: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  source_type: 'CARRIER_STATEMENT',
  file_name: `bang-ke-${n}.csv`,
  content_type: 'text/csv',
  size_bytes: 2048,
  sha256: CHECKSUM,
  uploaded_by_user_id: '11111111-1111-4111-8111-111111111111',
  created_at: '2026-12-04T03:00:00.000Z',
  ...over,
});
export const list = (items: unknown[], hasMore = false) => ({
  json: { data: { items, has_more: hasMore }, meta: { correlation_id: 'corr-list' } },
});
export const failure = (status: number, code: string, fields: unknown[] = []) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, fields },
    meta: { correlation_id: `corr-${status}` },
  },
});

const navigationStub = `export const usePathname = () => window.location.pathname;
  export const useSearchParams = () => new URLSearchParams(window.location.search);
  export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`;

let script: string;
export const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
export function allow(page: Page, ...statuses: number[]) {
  problems.get(page)!.allowed.push(...statuses);
}

/** Registers the bundle, runtime guard and session for the calling spec file. */
export function registerRawImportsHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/reconciliation/data-sources/page';
        import { AuthProvider } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        window.mountDataSources = (at = '/reconciliation/data-sources') => {
          window.history.replaceState(null, '', at);
          createRoot(document.getElementById('root')).render(
            <AuthProvider><AppShell defaultOpen><Page /></AppShell></AuthProvider>);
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
        body: '<!doctype html><html lang="vi"><head><title>Nguồn dữ liệu</title></head><body><div id="root"></div></body></html>',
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
    expect(problems.get(page)!.list).toEqual([]);
  });
}

/**
 * Routes the raw-imports endpoint and the shell's navigation reads, then mounts the page (at `at`,
 * path and query, when given).
 */
export async function serve(page: Page, answer: (url: URL, route: Route) => unknown, at?: string) {
  const seen: { url: URL; method: string; body: Buffer | null; type: string | undefined }[] = [];
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: { role: 'ACCOUNTANT' } } })
  );
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({
      json: {
        data: {
          roles: [
            {
              id: 'r1',
              code: 'ACCOUNTANT',
              is_system: true,
              permissions: [{ code: 'reconciliation:import_settlement_bank' }],
            },
          ],
        },
      },
    })
  );
  await page.route(`${ORIGIN}${LIST}*`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    seen.push({
      url,
      method: request.method(),
      body: request.postDataBuffer(),
      type: request.headers()['content-type'],
    });
    expect(request.headers().authorization).toBe('Bearer session-token');
    const reply = await answer(url, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (path) =>
      (window as unknown as { mountDataSources: (at?: string) => void }).mountDataSources(path),
    at
  );
  return seen;
}
