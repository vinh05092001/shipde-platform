import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { AuditEntry } from '../src/features/audit-log/api';

// FEAT-ADM-03 Slice B harness. The real /admin/audit page runs in the browser with its auth
// provider; the API answers through page.route, so no app server or shared service is used.
export const ORIGIN = 'http://audit.test';
export const SCREEN = '/admin/audit';
export const TOKEN = 'audit-test-session';
export const ACTOR = '7a2d2c2f-1111-4222-8333-955555555555';
/** Server text that must never reach the screen. */
export const SERVER_TEXT = 'unsafe backend diagnostic';

export const id = (n: number) => `6f1c1b1e-1111-4222-8333-${String(n).padStart(12, '0')}`;
export const event = (n: number, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id: id(n),
  occurred_at: '2026-12-02T08:15:30.123456Z',
  action: 'BRANCH_DEACTIVATED',
  entity_type: 'Branch',
  entity_id: '11111111-aaaa-4bbb-8ccc-000000000001',
  actor_user_id: ACTOR,
  ...over,
});
export const list = (items: unknown[], next: string | null, correlation = 'get-1') => ({
  json: {
    success: true,
    data: { items, next_cursor: next },
    meta: { correlation_id: correlation },
  },
});
export const failure = (status: number, correlation: string, fields?: unknown[]) => ({
  status,
  json: {
    success: false,
    error: { code: 'X', message: SERVER_TEXT, retryable: false, ...(fields ? { fields } : {}) },
    meta: { correlation_id: correlation },
  },
});

export type Query = Record<string, string>;
export interface AuditHarness {
  queries: Query[];
  handler: (route: Route, q: Query) => unknown;
  allow: (page: Page, ...codes: number[]) => void;
  open: (page: Page) => Promise<void>;
}

async function bundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const out = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/admin/audit/page';
        import { AuthProvider } from './src/context/AuthContext';
        createRoot(document.getElementById('root')).render(<AuthProvider><Page /></AuthProvider>);`,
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
  return out.outputFiles[0].text as string;
}

/** Fails a test on page or console errors, foreign requests and undeclared HTTP errors. */
export function auditHarness(): AuditHarness {
  let script = '';
  const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();
  const h: AuditHarness = {
    queries: [],
    handler: (route) => route.fulfill(list([event(1)], null)),
    allow: (page, ...codes) => problems.get(page)!.allowed.push(...codes),
    open: async (page) => {
      await page.addScriptTag({ content: script });
    },
  };
  test.beforeAll(async () => {
    script = await bundle();
  });
  test.beforeEach(async ({ page }) => {
    const state = { list: [] as string[], allowed: [] as number[] };
    problems.set(page, state);
    h.queries = [];
    h.handler = (route) => route.fulfill(list([event(1)], null));
    page.on('pageerror', (error) => state.list.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
        state.list.push(`console.error: ${message.text()}`);
    });
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol.startsWith('http') && url.origin !== ORIGIN)
        state.list.push(`unexpected request: ${url.href}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 400 && !state.allowed.includes(response.status()))
        state.list.push(`unexpected HTTP ${response.status()}: ${response.url()}`);
    });
    for (const path of ['/', SCREEN]) {
      await page.route(`${ORIGIN}${path}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
      );
    }
    await page.route(`${ORIGIN}/api/v1/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/v1/audit-logs' || route.request().method() !== 'GET') {
        state.list.push(`unexpected API call: ${route.request().method()} ${url.pathname}`);
        return route.abort();
      }
      const q = Object.fromEntries(url.searchParams);
      h.queries.push(q);
      return h.handler(route, q);
    });
    await page.goto(`${ORIGIN}${SCREEN}`);
    await page.evaluate((token) => {
      localStorage.setItem('shipde_token', token);
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', role: 'OWNER' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop mẫu' }));
    }, TOKEN);
  });
  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
    await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
  });
  return h;
}

/** A response held until the test releases it. */
export function hold() {
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => (release = done));
  return { gate, release };
}

export async function applyAuditStyles(page: Page) {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  const { css } = await postcss([tailwind({ base: process.cwd() })]).process(source, { from });
  await page.addStyleTag({ content: css });
}
