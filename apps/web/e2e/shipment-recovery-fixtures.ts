import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Page, Route } from '@playwright/test';

// FEAT-AVL-02 Slice B fixtures for shipment-recovery.interactions.spec.ts.
export const ORIGIN = 'http://recovery.test';
export const DRAFT = '5a0e7c1d-3b2f-4a6e-9c8d-7f6e5d4c3b2a';
export const PLAN_PATH = `/api/v1/shipment-drafts/${DRAFT}/recovery`;
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
const ids = ['a1', 'a2', 'a3', 'a4'].map((n) => `7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e${n}`);

export const account = (n: number, outcome: string, reason: string | null, actions: string[]) => ({
  account_id: ids[n],
  carrier_code: ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'][n],
  outcome,
  reason,
  actions,
});

/** No option: a missing ward, an outage, an account to repair and a portal-only carrier. */
export const noOption = (over: Record<string, unknown> = {}) => ({
  data: {
    draft_id: DRAFT,
    draft_version: 2,
    evidence_date: '2026-11-28',
    no_option: true,
    actions: ['EDIT_INPUT', 'RETRY', 'FIX_CONNECTION', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
    editable: true,
    input_issues: [
      { field: 'sender_warehouse', code: 'REQUIRED' },
      { field: 'recipient_ward', code: 'REQUIRED' },
    ],
    accounts: [
      account(0, 'UNKNOWN_ERROR', 'TEMPORARILY_UNAVAILABLE', ['RETRY', 'MANUAL_CARRIER']),
      account(1, 'ACCOUNT_ACTION_REQUIRED', 'ACCOUNT_NOT_VERIFIED', [
        'FIX_CONNECTION',
        'MANUAL_CARRIER',
      ]),
      account(2, 'MANUAL_ONLY', 'UNVERIFIED', ['MANUAL_CARRIER']),
    ],
    ...over,
  },
  meta: { correlation_id: 'corr-plan' },
});

/** After the ward was added and the carrier recovered: one account can be checked. */
export const withOption = () =>
  noOption({
    draft_version: 3,
    no_option: false,
    actions: ['CHECK_OPTIONS'],
    input_issues: [],
    accounts: [account(0, 'CHECKABLE', null, [])],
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
export const failure = (status: number) => ({
  error: { code: `E${status}`, message: SERVER_TEXT, retryable: false },
  meta: { correlation_id: `corr-${status}` },
});

const shellProfile = { data: { role: 'SHOP_OWNER' } };
const shellRoles = {
  data: {
    roles: [
      {
        id: 'r',
        code: 'SHOP_OWNER',
        is_system: true,
        permissions: [{ code: 'shipment:create_update' }],
      },
    ],
  },
};

const navigationStub = `export const usePathname = () => window.location.pathname;
  export const useSearchParams = () => new URLSearchParams(window.location.search);
  export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`;

/** The real route component inside AuthProvider and AppShell, as the root layout mounts it. */
export async function buildRecoveryBundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ShipmentRecoveryPage, ShipmentRecoveryPanel } from './src/features/shipment-recovery';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        const root = createRoot(document.getElementById('root'));
        const show = (page) => {
          window.history.replaceState(null, '', '/shipments/drafts/${DRAFT}/recovery');
          root.render(<AuthProvider><AppShell defaultOpen>{page}</AppShell></AuthProvider>);
        };
        window.renderRoute = () => show(<ShipmentRecoveryPage draftId="${DRAFT}" />);
        function Hosted() {
          const { token, logout } = useAuth();
          const host = { EDIT_INPUT: () => (window.hostCalls = [...(window.hostCalls || []), 'EDIT_INPUT']),
            KEEP_DRAFT: () => (window.hostCalls = [...(window.hostCalls || []), 'KEEP_DRAFT']) };
          return token ? <ShipmentRecoveryPanel draftId="${DRAFT}" token={token} onSignedOut={logout} host={host} /> : null;
        }
        window.renderHosted = () => show(<Hosted />);`,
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
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(ORIGIN),
    },
    tsconfig: resolve('tsconfig.json'),
  });
  return bundle.outputFiles[0].text;
}

export type Handler = (route: Route) => Promise<void>;
export interface RecoveryHarness {
  /** Answers for successive plan reads; the last one repeats. */
  answers: Handler[];
  reads: number;
  allowed: number[];
  problems: string[];
}

/** Serves pages and the A1 and shell APIs, signs in an owner and loads the bundle. */
export async function stubRecoveryPage(page: Page, script: string): Promise<RecoveryHarness> {
  const h: RecoveryHarness = { answers: [], reads: 0, allowed: [], problems: [] };
  const seen = h.problems;
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
      seen.push(`console.error: ${message.text()}`);
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !h.allowed.includes(response.status()))
      seen.push(`HTTP ${response.status()}: ${new URL(response.url()).pathname}`);
  });
  // Any page of the origin is an empty document, so a followed link lands without errors.
  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === PLAN_PATH && request.method() === 'GET') {
      const handler = h.answers.length > 1 ? h.answers.shift()! : h.answers[0];
      h.reads += 1;
      return handler(route);
    }
    if (path === '/api/v1/me') return reply(route, 200, shellProfile);
    if (path === '/api/v1/roles') return reply(route, 200, shellRoles);
    seen.push(`no fixture: ${request.method()} ${path}`);
    return reply(route, 404, failure(404));
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER', full_name: 'A' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  });
  await page.addScriptTag({ content: script });
  return h;
}
