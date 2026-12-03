import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { OutboxEventSummary } from '@shipde/contracts';

// FEAT-ADM-02 Slice B: the real page, AuthProvider and fetch decoding run in Chromium; only the
// HTTP answers are stubbed through page.route, so no app server or database is needed.
export const ORIGIN = 'http://jobs.test';
export const LIST = '/api/v1/admin/jobs/outbox-events';
export const SECRET = 'internal detail: relation outbox_events on db-host-7';
export const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

type Status = OutboxEventSummary['status'];

export function event(n: number, over: Partial<OutboxEventSummary> = {}): OutboxEventSummary {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    event_type: 'shipment.created',
    status: 'FAILED',
    attempts: 5,
    version: 7,
    has_error: true,
    correlation_id: '11111111-2222-4333-8444-555555555555',
    created_at: '2026-12-02T03:00:00.000Z',
    scheduled_at: '2026-12-02T03:05:00Z',
    ...over,
  };
}

export const counts = (FAILED: number, PENDING = 0, PROCESSING = 0) => ({
  FAILED,
  PENDING,
  PROCESSING,
});

export function list(
  data: OutboxEventSummary[],
  c = counts(data.length),
  status: Status = 'FAILED',
  page = 1
) {
  return {
    status: 200,
    headers: { 'x-correlation-id': CORR },
    json: {
      data,
      meta: { correlation_id: CORR, status, page, page_size: 50, total: c[status], counts: c },
    },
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

export const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
/** Declares the HTTP error statuses (and aborted requests) this test expects. */
export function allow(page: Page, ...statuses: number[]) {
  const state = problems.get(page)!;
  state.allowed.push(...statuses);
  state.aborts = true;
}

/** Registers the bundle, runtime guard and session for the calling spec file. */
export function registerJobsHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/admin/jobs/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountJobs = () => createRoot(document.getElementById('root')).render(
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
        body: '<!doctype html><html lang="vi"><head><title>Hàng đợi</title></head><body><div id="root"></div></body></html>',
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

/** Routes the list endpoint and records every query string it receives. */
export async function serve(page: Page, answer: (url: URL, route: Route) => unknown) {
  const seen: URL[] = [];
  await page.route(`${ORIGIN}${LIST}*`, async (route) => {
    const url = new URL(route.request().url());
    seen.push(url);
    expect(route.request().headers().authorization).toBe('Bearer operator-token');
    const reply = await answer(url, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountJobs: () => void }).mountJobs());
  return seen;
}
