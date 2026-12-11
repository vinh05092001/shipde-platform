import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { ExceptionWorkItem } from '@shipde/contracts';
import { ME_BODY, rolesBody } from '../src/tests/exception-access-fixtures';

// FEAT-EXC-02 Slice B: the real /exceptions page, AuthProvider and decoding run in Chromium; only
// the HTTP answers of /me, /roles and /exceptions are stubbed through page.route.
export const ORIGIN = 'https://exceptions.test';
export const SECRET = 'internal detail: relation exception_cases on db-host-7';
export const TOKEN = 'session-token';
/** The session a test signs in with in the same tab after TOKEN's session ended. */
export const NEXT_SID = '33333333-3333-4333-8333-333333333333';
const NEXT_EXP = 4102444800;
const NEXT_TOKEN = `v1.${Buffer.from(JSON.stringify({ sid: NEXT_SID, exp: NEXT_EXP })).toString('base64url')}.fixture`;

export const item = (n: number, over: Partial<ExceptionWorkItem> = {}): ExceptionWorkItem => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  shipment_id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  tracking_code: `GHN${String(n).padStart(9, '0')}`,
  carrier_code: 'GHN',
  shipment_status: 'OUT_FOR_DELIVERY',
  exception_type: 'DELIVERY_FAIL',
  status: 'OPEN',
  cod_amount: 1_250_000,
  assigned_to: null,
  warehouse_id: null,
  branch_id: null,
  priority_score: 0,
  deadline_at: '2026-12-03T02:00:00.000Z',
  due_state: 'OVERDUE',
  failed_attempts: 0,
  created_at: '2026-12-01T01:30:00.000Z',
  ...over,
});
export const detail = (data: ExceptionWorkItem, version: number) => ({
  json: {
    data,
    meta: { correlation_id: 'corr-detail', evaluated_at: '2026-12-03T03:00:00Z', version },
  },
});
export const list = (data: unknown[], page = 1) => ({
  json: {
    data,
    meta: {
      correlation_id: 'corr-list',
      page,
      page_size: 50,
      evaluated_at: '2026-12-03T03:00:00Z',
    },
  },
});
export const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    meta: { correlation_id: `corr-${status}` },
  },
});
/** On-contract ExceptionSummaryResponse (Slice A3, D22). */
export const summary = (over: Record<string, unknown> = {}) => ({
  json: {
    data: {
      status_groups: { NEEDS_ACTION: 12, WAITING_REATTEMPT: 3, RESCUED: 5, RETURNS: 2, ALL: 21 },
      due_states: { OVERDUE: 4, DUE_SOON: 3, ON_TRACK: 5 },
      unassigned: 6,
      open_cod_total: 18_450_000,
      ...over,
    },
    meta: { correlation_id: 'corr-summary', evaluated_at: '2026-12-03T03:00:00Z' },
  },
});
/** A colleague the default owner picker names (D27). */
export const COLLEAGUE = '22222222-2222-4222-8222-222222222222';
/** On-contract ExceptionAssigneesResponse (Slice A3, D27). */
export const assignees = () => ({
  json: {
    data: [
      { id: ME_BODY.data.id, display_name: 'CSKH' },
      { id: COLLEAGUE, display_name: 'Lan Kho' },
    ],
    meta: { correlation_id: 'corr-assignees' },
  },
});
/** On-contract /roles (RolesResponse): the access check decodes every field (review round 9). */
export const roles = (codes: string[]) => ({ json: rolesBody(codes) });

// Next's router hooks read the browser address, so the real AppShell runs outside Next.
const navigationStub = `export const usePathname = () => window.location.pathname;
  export const useSearchParams = () => new URLSearchParams(window.location.search);
  export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`;

let script: string;
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();
export const allow = (page: Page, ...statuses: number[]) =>
  problems.get(page)!.allowed.push(...statuses);

/** Registers the bundle, runtime guard and session for the calling spec file. */
export function registerWorkboxHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/exceptions/page';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        // Lets a spec sign in again in the same tab through the real AuthContext login().
        const SignInBridge = () => {
          const { login } = useAuth();
          window.signIn = () => login('cskh@shop.test', 'pw');
          return null;
        };
        window.mountWorkbox = (shell) => {
          window.history.replaceState(null, '', '/exceptions');
          createRoot(document.getElementById('root')).render(<AuthProvider><SignInBridge />
            {shell ? <AppShell defaultOpen><Page /></AppShell> : <Page />}</AuthProvider>);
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
    const state = { list: [] as string[], allowed: [] as number[] };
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
      // The workbox aborts a superseded list read when the tab or a filter changes.
      if (r.failure()?.errorText !== 'net::ERR_ABORTED') state.list.push(`failed: ${r.url()}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400 && !state.allowed.includes(r.status()))
        state.list.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Ngoại lệ</title></head><body><div id="root"></div></body></html>',
      })
    );
    await page.goto(`${ORIGIN}/`);
    await page.evaluate((token) => {
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'CSKH' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
      localStorage.setItem('shipde_token', token);
    }, TOKEN);
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
  });
}

type Reply = Parameters<Route['fulfill']>[0] | undefined;
/** `null` from `me` or `roles` stalls that request: it never gets a status line. */
interface Stubs {
  me?: () => Reply | null;
  roles?: () => Reply | null;
  list: (url: URL) => Reply | Promise<Reply>;
  /** GET /exceptions/summary (Slice B4); every query is pushed to `summarySeen`. */
  summary?: (url: URL) => Reply | Promise<Reply>;
  summarySeen?: URL[];
  /** GET /exceptions/assignees for the owner picker (D27); default: the signed-in user and Lan. */
  assignees?: () => Reply;
  /** GET /warehouses for the warehouse filter; the default shop has none. */
  warehouses?: () => Reply;
}
/**
 * Routes the three endpoints, mounts the page and records every list query. With `shell` the page
 * runs inside the real AppShell, which swaps to bare content (remounting the page) on sign-out.
 */
export async function serve(page: Page, stubs: Stubs, shell = false) {
  const seen: URL[] = [];
  const auth = async (route: Route) => {
    const request = route.request();
    const headers = request.headers();
    if (headers.authorization !== undefined) {
      expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(headers['x-shipde-session']).toBeUndefined();
    } else {
      expect(headers['x-shipde-session']).toBe(NEXT_SID);
      expect(await request.headerValue('cookie')).toBe(`__Host-shipde_session=${NEXT_TOKEN}`);
    }
  };
  await page.route(`${ORIGIN}/auth/login`, (route) =>
    route.fulfill({
      headers: {
        'set-cookie': `__Host-shipde_session=${NEXT_TOKEN}; HttpOnly; Secure; SameSite=Lax; Path=/`,
      },
      json: {
        data: {
          status: 'AUTHENTICATED',
          access_token: NEXT_TOKEN,
          user: { id: 'u1', full_name: 'CSKH' },
          merchant: { id: 'm1', name: 'Shop' },
        },
      },
    })
  );
  await page.route(`${ORIGIN}/api/v1/me`, async (route) => {
    await auth(route);
    const reply = stubs.me?.();
    if (reply === null) return;
    return route.fulfill(reply ?? { json: ME_BODY });
  });
  await page.route(`${ORIGIN}/api/v1/roles`, async (route) => {
    await auth(route);
    const reply = stubs.roles?.();
    if (reply === null) return;
    return route.fulfill(reply ?? roles(['shipment:track_exceptions']));
  });
  await page.route(`${ORIGIN}/api/v1/exceptions/summary*`, async (route) => {
    await auth(route);
    const url = new URL(route.request().url());
    stubs.summarySeen?.push(url);
    const reply = stubs.summary ? await stubs.summary(url) : summary();
    if (reply) await route.fulfill(reply);
  });
  await page.route(`${ORIGIN}/api/v1/exceptions/assignees`, async (route) => {
    await auth(route);
    return route.fulfill(stubs.assignees?.() ?? assignees());
  });
  await page.route(`${ORIGIN}/api/v1/warehouses*`, async (route) => {
    await auth(route);
    return route.fulfill(stubs.warehouses?.() ?? { json: { data: [] } });
  });
  await page.route(`${ORIGIN}/api/v1/exceptions*`, async (route) => {
    await auth(route);
    const url = new URL(route.request().url());
    seen.push(url);
    const reply = await stubs.list(url);
    if (reply) await route.fulfill(reply);
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (inShell) =>
      (window as unknown as { mountWorkbox: (shell: boolean) => void }).mountWorkbox(inShell),
    shell
  );
  return seen;
}
