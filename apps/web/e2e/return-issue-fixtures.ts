import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-RET-06 Slice B harness. Stubbed transport only: these tests prove how the returns tab uses
// listReturnIssueCases and openReturnIssueCase. Scope, locking and replay are covered by the API tests.
export const ORIGIN = 'http://localhost:47307';
export const RETURN_ID = '00000000-0000-4000-8000-0000000000a1';
export const CASES = `/api/v1/returns/${RETURN_ID}/issue-cases`;
export const CASE_ID = '00000000-0000-4000-8000-0000000000c1';
export const SHA = 'a'.repeat(64);
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';

export const detail = (issueType = 'DAMAGED', id = CASE_ID) => ({
  id,
  return_id: RETURN_ID,
  issue_type: issueType,
  waybill: 'GHN123456',
  opened_by: '00000000-0000-4000-8000-0000000000b1',
  opened_at: '2026-12-04T02:00:00.000Z',
  discrepancy: {
    id: '00000000-0000-4000-8000-0000000000d1',
    type: 'R1_RETURN_GOODS',
    status: 'OPEN',
    amount: 0,
    resolved_at: null,
  },
  evidence: [
    {
      id: '00000000-0000-4000-8000-0000000000e1',
      mime_type: 'image/png',
      file_size: 2048,
      checksum_sha256: SHA,
      status: 'ACTIVE',
      uploaded_at: '2026-12-04T01:00:00.000Z',
    },
  ],
});
export const listBody = (data: unknown[] = [detail()], top: Record<string, unknown> = {}) => ({
  success: true,
  data,
  meta: { correlation_id: 'corr-list' },
  ...top,
});
export const caseBody = (over: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    id: CASE_ID,
    return_id: RETURN_ID,
    discrepancy_id: '00000000-0000-4000-8000-0000000000d1',
    issue_type: 'DAMAGED',
    waybill: 'GHN123456',
    evidence_attachment_ids: ['00000000-0000-4000-8000-0000000000e1'],
    opened_by: '00000000-0000-4000-8000-0000000000b1',
    opened_at: '2026-12-04T02:00:00.000Z',
    ...over,
  },
  meta: { correlation_id: 'corr-open' },
});
export const failure = (code: string, retryable = false) => ({
  error: { code, message: SERVER_TEXT, retryable },
  meta: { correlation_id: `corr-${code}` },
});

export const reply = (
  route: Route,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const roles = (codes: string[]) => ({
  data: {
    roles: [
      {
        id: 'r-wh',
        code: 'WAREHOUSE',
        is_system: true,
        permissions: codes.map((code) => ({ code })),
      },
    ],
  },
});
export const grant = (codes: string[]) => (route: Route, path: string) =>
  path === '/api/v1/me'
    ? reply(route, 200, { data: { role: 'WAREHOUSE', custom_role_id: null } })
    : reply(route, 200, roles(codes));

type Handler = (route: Route) => Promise<void>;
export type Sent = { method: string; path: string; auth: string; body: unknown };
export const stub = {
  list: ((route) => reply(route, 200, listBody([]))) as Handler,
  open: ((route) => reply(route, 201, caseBody())) as Handler,
  access: grant(['shipment:receive_return']) as (route: Route, path: string) => Promise<void>,
  sent: [] as Sent[],
};
/** Answers in order, one per request; a request past the end fails the test. */
export const queue =
  (...answers: Handler[]): Handler =>
  (route) => {
    const next = answers.shift();
    if (!next) throw new Error('no answer left');
    return next(route);
  };
/** Holds the next answer of `kind` until the returned release is called. */
export const hold = (kind: 'list' | 'open') => {
  let release!: (respond: Handler) => void;
  const answer = new Promise<Handler>((done) => (release = done));
  stub[kind] = async (route) => (await answer)(route);
  return (respond: Handler) => release(respond);
};
const problems = new WeakMap<Page, string[]>();
const allowed = new WeakMap<Page, string[]>();
export const allow = (page: Page, ...entries: string[]) => allowed.get(page)!.push(...entries);
export const opens = () => stub.sent.filter((entry) => entry.method === 'POST');
export const lists = () => stub.sent.filter((entry) => entry.method === 'GET');

export const signIn = (page: Page, session = 'x') =>
  page.evaluate((tag) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.${tag}`);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'u-1', merchant_id: 'm-1', role: 'WAREHOUSE', full_name: 'Kho' })
    );
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm-1', name: 'Shop mẫu' }));
  }, session);
/** Types the return id and asks for its cases; the caller waits for the answer on screen. */
export async function loadReturn(page: Page, id = RETURN_ID) {
  await page.getByTestId('issue-return-id').fill(id);
  await page.getByTestId('issue-load').click();
}

let script: string;
/** Opens a fresh page, signs in and mounts the panel: the access check runs again. */
export async function mount(page: Page) {
  await page.goto(`${ORIGIN}/`);
  await signIn(page);
  await page.addScriptTag({ content: script });
}
/** Registers the stubbed page, transport and problem checks for the calling spec file. */
export function installHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { ReturnIssuePanel } from './src/features/return-issues/ReturnIssuePanel';
          import { AuthProvider, useAuth } from './src/context/AuthContext';
          // Same gate as the console route (page.tsx): signed out, the panel is not mounted at all.
          function Harness() {
            return useAuth().isAuthenticated ? <ReturnIssuePanel /> : null;
          }
          createRoot(document.getElementById('root')).render(<AuthProvider><Harness /></AuthProvider>);`,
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
    script = bundle.outputFiles[0].text;
  });

  test.beforeEach(async ({ page }) => {
    const seen: string[] = [];
    problems.set(page, seen);
    allowed.set(page, []);
    stub.sent = [];
    stub.list = (route) => reply(route, 200, listBody([]));
    stub.open = (route) => reply(route, 201, caseBody());
    stub.access = grant(['shipment:receive_return']);
    page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
        seen.push(`console.error: ${message.text()}`);
      }
    });
    page.on('request', (request) => {
      if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
    });
    page.on('response', (response) => {
      const { pathname } = new URL(response.url());
      const ok = allowed.get(page)!.includes(`${response.status()} ${pathname}`);
      if (response.status() >= 400 && !ok) seen.push(`HTTP ${response.status()}: ${pathname}`);
    });
    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    );
    await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/v1/me' || path === '/api/v1/roles') return stub.access(route, path);
      if (path.startsWith('/api/v1/returns/')) {
        const method = request.method();
        const auth = request.headers().authorization ?? '';
        stub.sent.push({ method, path, auth, body: request.postDataJSON() });
        return method === 'POST' ? stub.open(route) : stub.list(route);
      }
      seen.push(`no fixture: ${path}`);
      return reply(route, 404, {});
    });
    await mount(page);
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)).toEqual([]);
    await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
  });
}
