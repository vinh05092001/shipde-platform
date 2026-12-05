import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';
import { contractErrors } from './openapi-response';

// FEAT-MAT-01 Slice B harness for waybill-matching.interactions.spec.ts: the real WaybillMatchPage
// inside AuthProvider, with matchCarrierStatementWaybills served by page.route. Tenant scope, RBAC
// and the stored results are covered by the A2 supertests.
export const ORIGIN = 'http://waybill-matching.test';
export const IMPORT = 'aaaaaaaa-0000-4000-8000-000000000001';
export const PATH = `/api/v1/carrier-statements/imports/${IMPORT}/waybill-matches`;
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const OPERATION = 'matchCarrierStatementWaybills';

export interface Stub {
  status: number;
  json: unknown;
  /** Off-contract on purpose: skips the OpenAPI check. */
  offContract?: boolean;
}

export const counts = (MATCHED: number, NO_MATCH = 0, AMBIGUOUS = 0) => ({
  MATCHED,
  NO_MATCH,
  AMBIGUOUS,
});
export const matched = (
  status: number,
  c = counts(3, 1, 1),
  over: Record<string, unknown> = {}
): Stub => ({
  status,
  json: {
    data: {
      import_id: IMPORT,
      carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
      normalization_version: 1,
      line_count: c.MATCHED + c.NO_MATCH + c.AMBIGUOUS,
      counts: c,
      matched_by: 'cccccccc-0000-4000-8000-000000000003',
      matched_at: '2026-12-04T03:00:00.000Z',
      ...over,
    },
    meta: { correlation_id: `corr-${status}` },
  },
});
export const failure = (status: number, code = 'X'): Stub => ({
  status,
  json: {
    error: { code, message: SERVER_TEXT, retryable: status >= 500 || code === 'CONFLICT' },
    meta: { correlation_id: `corr-${status}` },
  },
});

export type Answer = Stub | 'drop' | ((route: Route) => Promise<void>);
export interface Harness {
  /** Answers POSTs in order; the last answer repeats. */
  answers: Answer[];
  posts: number;
  problems: string[];
  /** Slice C1: answers the per-line GETs in order (the last repeats); the query of each GET. */
  lines?: Answer[];
  gets?: string[];
}

export const LINES_OPERATION = 'listCarrierStatementWaybillMatches';

async function answer(route: Route, list: Answer[], operation: string) {
  const next = list.length > 1 ? list.shift()! : list[0];
  if (next === 'drop') return route.abort('connectionreset');
  if (typeof next === 'function') return next(route);
  if (!next.offContract)
    expect(contractErrors(operation, next.status, next.json), operation).toEqual([]);
  return route.fulfill({
    status: next.status,
    contentType: 'application/json',
    body: JSON.stringify(next.json),
  });
}

export async function buildBundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { WaybillMatchPage } from './src/features/waybill-matching';
        import { AuthProvider } from './src/context/AuthContext';
        window.history.replaceState(null, '', '/reconciliation/imports/${IMPORT}/waybill-matches');
        createRoot(document.getElementById('root')).render(
          <AuthProvider><WaybillMatchPage importId="${IMPORT}" /></AuthProvider>);`,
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
  return bundle.outputFiles[0].text;
}

export const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;

export async function openPage(page: Page, script: string, h: Harness) {
  page.on('pageerror', (e) => h.problems.push(`pageerror: ${e.message}`));
  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Khớp vận đơn</title></head><body><main id="root"></main></body></html>',
      })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === PATH && request.method() === 'GET' && h.lines) {
      h.gets?.push(url.search);
      expect(request.headers().authorization).toBe(`Bearer ${TOKEN}`);
      return answer(route, h.lines, LINES_OPERATION);
    }
    if (path !== PATH || request.method() !== 'POST') {
      h.problems.push(`no fixture: ${request.method()} ${path}`);
      return route.fulfill({ status: 404, body: '{}' });
    }
    h.posts++;
    expect(request.headers().authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.postData()).toBeNull();
    return answer(route, h.answers, OPERATION);
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((token) => {
    localStorage.setItem('shipde_token', token);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER', full_name: 'A' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  }, TOKEN);
  await page.addScriptTag({ content: script });
}
