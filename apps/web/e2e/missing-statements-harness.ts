import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';
import { contractErrors } from './openapi-response';

// FEAT-MIS-01 Slice B harness for missing-statements.interactions.spec.ts: the real
// MissingStatementsPage inside AuthProvider, with listMissingStatements served by page.route.
// Tenant scope, RBAC and the classification are covered by the A2 unit and PostgreSQL specs.
export const ORIGIN = 'http://missing-statements.test';
export const PATH = '/api/v1/missing-statements';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const OPERATION = 'listMissingStatements';
const VERSION = 'cccccccc-0000-4000-8000-000000000003';

export interface Stub {
  status: number;
  json: unknown;
  /** Off-contract on purpose: skips the OpenAPI check. */
  offContract?: boolean;
}

export const row = (n: number, state = 'OVERDUE_MISSING_COD_SUSPECTED') =>
  state === 'DATA_INCOMPLETE'
    ? {
        shipment_id: `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`,
        tracking_code: `GHN${n}`,
        carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
        delivered_at: null,
        state,
        reason_code: 'NO_DELIVERY_TIME',
        policy_version_id: null,
        milestones: null,
      }
    : {
        shipment_id: `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`,
        tracking_code: `GHN${n}`,
        carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
        delivered_at: '2026-11-01T03:00:00.000Z',
        state,
        reason_code: null,
        policy_version_id: VERSION,
        milestones: {
          a: '2026-11-03T03:00:00.000Z',
          b: '2026-11-06T10:00:00.000Z',
          c: '2026-11-11T17:00:00.000Z',
        },
      };
export const listed = (rows: unknown[], page = 1, hasMore = false): Stub => ({
  status: 200,
  json: {
    data: rows,
    meta: { correlation_id: `corr-p${page}`, page, page_size: 200, has_more: hasMore },
  },
});
export const failure = (status: number, code = 'X'): Stub => ({
  status,
  json: {
    error: { code, message: SERVER_TEXT, retryable: status >= 500 },
    meta: { correlation_id: `corr-${status}` },
  },
});

export type Answer = Stub | 'drop' | ((route: Route) => Promise<void>);
export interface Harness {
  /** Answers GETs in order; the last answer repeats. */
  answers: Answer[];
  /** The `page` query of every GET, in order. */
  pages: string[];
  problems: string[];
}

export async function buildBundle(): Promise<string> {
  const webRoot = resolve(process.cwd());
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `missing-statements-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { MissingStatementsPage } from '../../src/features/missing-statements/MissingStatementsPage';
import { AuthProvider } from '../../src/context/AuthContext';
window.history.replaceState(null, '', '/reconciliation/missing-statements');
const root = createRoot(document.getElementById('root')!);
const mount = (sessionKey = 0) =>
  root.render(<AuthProvider key={sessionKey}><MissingStatementsPage /></AuthProvider>);
(window as unknown as { __remountSession?: (k: number) => void }).__remountSession = mount;
mount(0);
`,
    'utf8'
  );
  try {
    return execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="test"',
        '--define',
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(ORIGIN)}`,
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
}

export const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;

let cachedCss: string | undefined;
async function buildStyles(): Promise<string> {
  if (cachedCss) return cachedCss;
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = require(
    createRequire(require.resolve('@tailwindcss/postcss')).resolve('postcss')
  );
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);\r?\n/m, '');
  const result = await postcss([tailwind({ base: process.cwd() })]).process(source, { from });
  cachedCss = result.css as string;
  return cachedCss;
}

export async function openPage(page: Page, script: string, h: Harness) {
  const css = await buildStyles();
  page.on('pageerror', (e) => h.problems.push(`pageerror: ${e.message}`));
  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="vi"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Vận đơn chưa có bảng kê</title><style>${css}</style></head><body><div id="root"></div></body></html>`,
      })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname !== PATH || request.method() !== 'GET') {
      h.problems.push(`no fixture: ${request.method()} ${url.pathname}`);
      return route.fulfill({ status: 404, body: '{}' });
    }
    h.pages.push(url.searchParams.get('page') ?? '');
    expect(url.searchParams.get('page_size')).toBe('200');
    expect(request.headers().authorization).toBe(`Bearer ${TOKEN}`);
    const answer = h.answers.length > 1 ? h.answers.shift()! : h.answers[0];
    if (answer === 'drop') return route.abort('connectionreset');
    if (typeof answer === 'function') return answer(route);
    if (!answer.offContract)
      expect(contractErrors(OPERATION, answer.status, answer.json), OPERATION).toEqual([]);
    return route.fulfill({
      status: answer.status,
      contentType: 'application/json',
      body: JSON.stringify(answer.json),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((token) => {
    localStorage.setItem('shipde_token', token);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER', full_name: 'A' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  }, TOKEN);
  await page.addScriptTag({ content: script });
}
