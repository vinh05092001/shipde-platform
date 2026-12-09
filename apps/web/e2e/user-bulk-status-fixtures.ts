import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';

// FEAT-COM-03 B1 stubs for user-bulk-status.interactions.spec.ts. Stubbed transport only.
export const ORIGIN = 'http://users-bulk.test';
export const SELF = '00000000-0000-4000-8000-000000000001';
export const HOA = 'b0000000-0000-0000-0000-000000000002';
// Upper-case ids are sent lower-case, as the API echoes them.
export const MINH = 'C0000000-0000-0000-0000-000000000003';
export const minh = MINH.toLowerCase();
export const BULK = '/api/v1/bulk-actions';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';

type Handler = (route: Route) => Promise<void>;
type Item = [id: string, ok: boolean, code?: string];

const member = (id: string, full_name: string, status = 'ACTIVE') => ({
  id,
  full_name,
  email: `${id.slice(-1)}@example.test`,
  phone: null,
  role: 'OPS_CSKH',
  store_scopes: [],
  warehouse_scopes: [],
  carrier_account_scopes: [],
  status,
  created_at: '2026-12-01T00:00:00.000Z',
  last_active_at: null,
});

/** A BulkActionResponse as the API builds it; `extra` adds or overrides `data` keys. */
export function answer(action: string, items: Item[], extra: Record<string, unknown> = {}) {
  const status = action === 'activate' ? 'active' : 'suspended';
  const results = items.map(([id, ok, code]) =>
    ok
      ? { id, status: 'SUCCEEDED', data: { id, status, ...(code && { note: code }) } }
      : { id, status: 'FAILED', error: { code, message: SERVER_TEXT } }
  );
  const succeeded = items.filter((i) => i[1]).map((i) => i[0]);
  const failed = items.filter((i) => !i[1]).map((i) => i[0]);
  return {
    data: {
      batch_id: 'd0000000-0000-4000-8000-000000000009',
      entity_type: 'users',
      action,
      total_count: items.length,
      success_count: succeeded.length,
      failure_count: failed.length,
      is_partial_failure: succeeded.length > 0 && failed.length > 0,
      results,
      succeeded_ids: succeeded,
      failed_ids: failed,
      ...extra,
    },
    meta: { correlation_id: 'corr-ok-1', timestamp: '2026-12-02T00:00:00.000Z' },
  };
}

export const failure = (code: string) => ({
  error: { code, message: SERVER_TEXT, retryable: false },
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

export const roles =
  (permissions: string[]): Handler =>
  (route) =>
    reply(route, 200, {
      data: {
        roles: [
          {
            id: 'r-owner',
            code: 'OWNER',
            is_system: true,
            permissions: permissions.map((code) => ({ code })),
          },
        ],
      },
      meta: { correlation_id: 'roles' },
    });

export async function bundleScript(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { UserManagementTab } from './src/components/UserManagementTab';
        import { AuthProvider } from './src/context/AuthContext';
        // The toggle unmounts the list, as leaving the Team settings section does.
        function Page() {
          const [shown, setShown] = React.useState(true);
          return <AuthProvider>
            <button type="button" data-testid="toggle-list" onClick={() => setShown(!shown)}>
              Danh sách</button>
            {shown && <UserManagementTab />}</AuthProvider>;
        }
        createRoot(document.getElementById('root')).render(<Page />);`,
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

/** Per-test stub state: requests seen, handlers a test can swap, and expected error statuses. */
export interface Harness {
  problems: string[];
  allowed: string[];
  sent: { key: string; body: unknown }[];
  lists: number;
  bulk: Handler;
  me: Handler;
  roles: Handler;
}

export async function installStubs(page: Page): Promise<Harness> {
  const h: Harness = {
    problems: [],
    allowed: [],
    sent: [],
    lists: 0,
    bulk: (route) => reply(route, 200, answer('deactivate', [[HOA, true]])),
    me: (route) => reply(route, 200, { data: { id: SELF, role: 'OWNER', custom_role_id: null } }),
    roles: roles(['iam:manage_users']),
  };
  page.on('pageerror', (error) => h.problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      h.problems.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) h.problems.push(`unexpected: ${request.url()}`);
  });
  page.on('response', (response) => {
    const seen = `${response.status()} ${new URL(response.url()).pathname}`;
    if (response.status() >= 400 && !h.allowed.includes(seen)) h.problems.push(`HTTP ${seen}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === BULK) {
      h.sent.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      return h.bulk(route);
    }
    if (path === '/api/v1/invitations') {
      // The invitations tab badge reads the pending count up front.
      return reply(route, 200, {
        data: [],
        meta: { total: 0, page: 1, limit: 1, correlation_id: 'invite-count' },
      });
    }
    if (path === '/api/v1/me') return h.me(route);
    if (path === '/api/v1/roles') return h.roles(route);
    if (path === '/api/v1/users') {
      h.lists += 1;
      const data = [
        member(SELF, 'Chủ shop'),
        member(HOA, 'Trần Thị Hoa'),
        member(MINH, 'Lê Minh', 'SUSPENDED'),
      ];
      return reply(route, 200, {
        data,
        meta: { page: 1, limit: 20, total: data.length, total_pages: 1, correlation_id: 'list' },
      });
    }
    h.problems.push(`no fixture: ${path}`);
    return reply(route, 200, { data: [], meta: { correlation_id: 'none' } });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((self) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
    localStorage.setItem('shipde_user', JSON.stringify({ id: self, role: 'OWNER' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  }, SELF);
  return h;
}

/** Holds the next bulk answer until the test releases it. */
export function hold(h: Harness) {
  let release!: (respond: Handler) => void;
  const pending = new Promise<Handler>((done) => (release = done));
  h.bulk = async (route) => (await pending)(route);
  return (respond: Handler) => release(respond);
}

export async function start(page: Page, script: string) {
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId(`user-row-${HOA}`)).toBeVisible();
}
