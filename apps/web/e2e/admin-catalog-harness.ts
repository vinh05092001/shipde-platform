import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { CarrierCatalogRevisionSummary } from '@shipde/contracts';

// FEAT-ADM-01 Slice B: the real page, AuthProvider and fetch decoding run in Chromium; only the
// HTTP answers are stubbed through page.route, so no app server or database is needed.
export const ORIGIN = 'http://catalog.test';
export const LIST = '/api/v1/admin/carrier-catalog/revisions';
export const SECRET = 'internal detail: relation carriers on db-host-7';
export const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
export const LIVE = 'CATALOG-2026-10-31';

export function revision(
  name: string,
  counts: Partial<CarrierCatalogRevisionSummary['counts']> = {}
): CarrierCatalogRevisionSummary {
  return {
    catalog_revision: name,
    live: name === LIVE,
    counts: {
      carriers: 0,
      services: 0,
      statuses: 0,
      fee_components: 0,
      mappings: 0,
      unmapped_mappings: 0,
      ...counts,
    },
  };
}

export function list(data: unknown[], truncated = false, live = LIVE) {
  return {
    status: 200,
    headers: { 'x-correlation-id': CORR, 'cache-control': 'private, no-store' },
    json: { data, meta: { correlation_id: CORR, live_revision: live, truncated } },
  };
}

export const failure = (status: number, code: string) => ({
  status,
  headers: { 'x-correlation-id': `corr-${status}` },
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    meta: { correlation_id: `corr-${status}` },
  },
});

let script: string;

const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
/** Declares the HTTP error statuses (and aborted requests) this test expects. */
export function allow(page: Page, ...statuses: number[]) {
  const state = problems.get(page)!;
  state.allowed.push(...statuses);
  state.aborts = true;
}

/** Registers the bundle, runtime guard and operator session for the calling spec file. */
export function registerCatalogHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/admin/catalog/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountCatalog = () => createRoot(document.getElementById('root')).render(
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
    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Danh mục</title></head><body><div id="root"></div></body></html>',
      })
    );
    await page.goto(`${ORIGIN}/`);
    await page.evaluate(() => {
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Vận hành' }));
      // A platform operator has no shop: login stores the merchant as JSON null.
      localStorage.setItem('shipde_merchant', 'null');
      localStorage.setItem('shipde_token', 'operator-token');
    });
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
  });
}

/** Routes the list endpoint, mounts the page and returns how many reads it received. */
export async function serve(page: Page, answer: (route: Route) => unknown) {
  const seen: string[] = [];
  await page.route(`${ORIGIN}${LIST}*`, async (route) => {
    seen.push(route.request().method());
    expect(route.request().headers().authorization).toBe('Bearer operator-token');
    const reply = await answer(route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountCatalog: () => void }).mountCatalog());
  return seen;
}
