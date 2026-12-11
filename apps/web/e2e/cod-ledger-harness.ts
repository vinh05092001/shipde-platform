import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { CodLedgerEntry } from '@shipde/contracts';

// FEAT-COD-01 Slice B: the real page, AuthProvider and fetch decoding run in Chromium; only the
// HTTP answers are stubbed through page.route, so no app server or database is needed.
export const ORIGIN = 'http://cod-ledger.test';
export const LIST = '/api/v1/cod-ledger';
export const LEDGER_SESSION_ID = '11111111-1111-4111-8111-111111111111';
const FIXTURE_EXP = 4102444800;
export const LEDGER_SESSION_REFERENCE = `cookie-session.${LEDGER_SESSION_ID}.${FIXTURE_EXP}`;
export const REPLACEMENT_SESSION_REFERENCE = `cookie-session.22222222-2222-4222-8222-222222222222.${FIXTURE_EXP}`;
export const SECRET = 'internal detail: relation statement_rows on db-host-7';
export const STATEMENT_A = 'aaaaaaaa-0000-4000-8000-000000000001';
export const STATEMENT_B = 'bbbbbbbb-0000-4000-8000-000000000002';

/** A MATCHED line by default; overrides must keep amounts consistent with the state. */
export function entry(n: number, over: Partial<CodLedgerEntry> = {}): CodLedgerEntry {
  return {
    shipment_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    tracking_code: `GHN${String(n).padStart(6, '0')}`,
    order_code: `DH-${n}`,
    carrier_code: 'GHN',
    delivered_at: '2026-12-02T03:00:00.000Z',
    expected_cod_vnd: 250000,
    carrier_reported_cod_vnd: 250000,
    difference_vnd: 0,
    statement_count: 1,
    statement_reports: [{ statement_id: STATEMENT_A, carrier_reported_cod_vnd: 250000 }],
    state: 'MATCHED',
    ...over,
  };
}

export const short = (n: number) =>
  entry(n, {
    carrier_reported_cod_vnd: 200000,
    difference_vnd: -50000,
    statement_reports: [{ statement_id: STATEMENT_A, carrier_reported_cod_vnd: 200000 }],
    state: 'SHORT',
  });
export const awaiting = (n: number) =>
  entry(n, {
    carrier_code: 'JT',
    delivered_at: null,
    carrier_reported_cod_vnd: null,
    difference_vnd: null,
    statement_count: 0,
    statement_reports: [],
    state: 'AWAITING_CARRIER_REPORT',
  });
export const multiple = (n: number) =>
  entry(n, {
    carrier_reported_cod_vnd: null,
    difference_vnd: null,
    statement_count: 2,
    statement_reports: [
      { statement_id: STATEMENT_A, carrier_reported_cod_vnd: 250000 },
      { statement_id: STATEMENT_B, carrier_reported_cod_vnd: 120000 },
    ],
    state: 'MULTIPLE_STATEMENTS',
  });

export const list = (data: CodLedgerEntry[], page = 1, correlation = 'corr-list') => ({
  json: { data, meta: { correlation_id: correlation, page, page_size: 50 } },
});
export const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    meta: { correlation_id: `corr-${status}` },
  },
});

// Mirror same-page App Router navigation so the real filters can follow Back and Forward.
const navigationStub = `
  import { useSyncExternalStore } from 'react';
  const subscribe = (notify) => {
    window.addEventListener('popstate', notify);
    return () => window.removeEventListener('popstate', notify);
  };
  const useAddress = (read) => useSyncExternalStore(subscribe, read);
  const changeAddress = (method, href) => {
    window.history[method](null, '', href);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };
  const router = {
    push: (href) => changeAddress('pushState', href),
    replace: (href) => changeAddress('replaceState', href),
    prefetch() {},
  };
  export const usePathname = () => useAddress(() => window.location.pathname);
  export const useSearchParams = () => new URLSearchParams(useAddress(() => window.location.search));
  export const useRouter = () => router;`;

let script: string;

// Fails a test on a page error, console error, foreign request, undeclared 4xx/5xx or a failed
// request other than an abort the test expects.
export const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
export function allow(page: Page, ...statuses: number[]) {
  problems.get(page)!.allowed.push(...statuses);
}

/** The ledger page inside the real AppShell; `window.mountLedger()` renders it. */
const LEDGER_APP = `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/reconciliation/cod-ledger/page';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        // window.harnessAuth is the live auth context; the 'harness:ledger' event (detail false)
        // swaps the ledger for another screen, as navigating away and Back would.
        function Screens() {
          window.harnessAuth = useAuth();
          // Kept on window: AppShell remounts this subtree whenever the token appears or clears.
          const [ledger, setLedger] = React.useState(() => window.harnessLedger !== false);
          React.useEffect(() => {
            const on = (e) => setLedger((window.harnessLedger = e.detail));
            window.addEventListener('harness:ledger', on);
            return () => window.removeEventListener('harness:ledger', on);
          }, []);
          return ledger ? <Page /> : <p data-testid="elsewhere">Tổng quan</p>;
        }
        // The page runs inside the real AppShell, which swaps to bare content (remounting the
        // page) when the token clears, exactly as in the app.
        window.mountLedger = () => {
          window.history.replaceState(null, '', '/reconciliation/cod-ledger');
          createRoot(document.getElementById('root')).render(
            <AuthProvider><AppShell defaultOpen><Screens /></AppShell></AuthProvider>);
        };`;

/**
 * Registers the bundle, runtime guard and session for the calling spec file. `app` is the bundled
 * entry (default: the COD ledger); it must define the mount function its spec calls.
 */
export function registerLedgerHarness(app = LEDGER_APP) {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: app,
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
            stub.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
              contents: navigationStub,
              resolveDir: process.cwd(),
            }));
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
        body: '<!doctype html><html lang="vi"><head><title>Sổ COD</title></head><body><div id="root"></div></body></html>',
      })
    );
    // Carrier account pickers read the safe options list; a spec may route it again to override.
    await serveAccountOptions(page);
    await page.goto(`${ORIGIN}/`);
    await page.evaluate((sessionReference) => {
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
      localStorage.setItem('shipde_session_ref', sessionReference);
    }, LEDGER_SESSION_REFERENCE);
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
  });
}

/** The account every picker in these specs offers by default. */
export const OPTION_ACCOUNT = '11111111-1111-4111-8111-111111111111';

const isAccountOptions = (url: URL) =>
  url.origin === ORIGIN && url.pathname === '/api/v1/carrier-accounts/options';

/** GET /carrier-accounts/options answers these ids (one GHN account by default), or `reply`. */
export async function serveAccountOptions(
  page: Page,
  ids: string[] = [OPTION_ACCOUNT],
  reply?: Parameters<Route['fulfill']>[0]
) {
  await page.unroute(isAccountOptions);
  await page.route(isAccountOptions, (route) =>
    route.fulfill(
      reply ?? {
        json: {
          data: ids.map((id, i) => ({
            id,
            carrier_code: 'GHN',
            alias: `Kho ${i + 1}`,
            environment: 'production',
            permission_profile: 'ACTION',
            status: 'ACTIVE',
            warehouse_id: null,
          })),
          meta: { correlation_id: 'corr-options', page: 1, page_size: 200 },
        },
      }
    )
  );
}

/**
 * Routes the ledger endpoint (or `options.list`) and the shell's navigation reads, mounts the page
 * inside the real AppShell (at `options.at` when the bundled entry routes by path) and records every
 * query string the endpoint receives.
 */
export async function serve(
  page: Page,
  answer: (url: URL, route: Route) => unknown,
  options: {
    list?: string;
    at?: string;
    match?: RegExp;
    /** The shell role's permission codes (default: the accountant's review permission). */
    permissions?: string[];
    /** The shell's /me profile (default: an ACCOUNTANT). */
    me?: Record<string, unknown>;
    /** How many of the shell's first /roles reads answer 500 before the roles list (default 0). */
    rolesFailures?: number;
  } = {}
) {
  const seen: URL[] = [];
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: options.me ?? { role: 'ACCOUNTANT' } } })
  );
  let rolesFailures = options.rolesFailures ?? 0;
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    rolesFailures-- > 0
      ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } })
      : route.fulfill({
          json: {
            data: {
              roles: [
                {
                  id: 'r1',
                  code: 'ACCOUNTANT',
                  is_system: true,
                  permissions: (options.permissions ?? ['reconciliation:run_review_audit']).map(
                    (code) => ({ code })
                  ),
                },
              ],
            },
          },
        })
  );
  await page.route(options.match ?? `${ORIGIN}${options.list ?? LIST}*`, async (route) => {
    const url = new URL(route.request().url());
    seen.push(url);
    expect(route.request().headers().authorization).toBeUndefined();
    expect(route.request().headers()['x-shipde-session']).toBe(LEDGER_SESSION_ID);
    const reply = await answer(url, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (at) => (window as unknown as { mountLedger: (at?: string) => void }).mountLedger(at),
    options.at
  );
  return seen;
}
