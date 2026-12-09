import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import { contractErrors } from './openapi-response';

// FEAT-COM-02 B4 shared harness for user-list.interactions.spec.ts: bundles the real
// UsersSettingsPage inside AuthProvider with Bun, stubs /api/v1/users, /me, /roles and
// user write endpoints via page.route, validates 200 list payloads against OpenAPI, and
// fails on console/page errors, foreign requests, undeclared HTTP >= 400 and echoed server text.
export const ORIGIN = 'http://users-list.test';
export const SCREEN = '/settings/users';
export const LIST = '/api/v1/users';
export const BULK = '/api/v1/bulk-actions';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const SELF = '00000000-0000-4000-8000-000000000001';
export const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;
export const NEWER_TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102448400, tab: 2 })).toString('base64')}.y`;

export type Query = Record<string, string>;

export const userId = (n: number) => `33333333-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;

export const userRow = (
  n: number,
  overrides: { role?: string; status?: string; full_name?: string } = {}
) => ({
  id: userId(n),
  full_name: overrides.full_name ?? `Nhân viên ${n}`,
  email: `user${n}@example.test`,
  phone: `090000${String(n).padStart(4, '0')}`,
  role: overrides.role ?? (n === 1 ? 'OWNER' : 'OPS_CSKH'),
  custom_role_id: null,
  custom_role: null,
  status: overrides.status ?? 'ACTIVE',
  store_scopes: n === 1 ? ['*'] : ['store_01'],
  warehouse_scopes: n === 1 ? ['*'] : ['wh_tanbinh'],
  carrier_account_scopes: [],
  created_at: '2026-12-01T08:00:00.000Z',
  last_active_at: null,
});

/** Well-formed ListUsersResponse matching docs/product-spec/contracts/openapi.yaml. */
export function pageFor(
  q: Query,
  total: number,
  overrides: { role?: string; status?: string } = {}
) {
  const page = Number(q.page || '1');
  const limit = Number(q.limit || '20');
  const first = (page - 1) * limit + 1;
  const count = Math.max(0, Math.min(limit, total - first + 1));
  const data: Record<string, unknown>[] = Array.from({ length: count }, (_, i) =>
    userRow(first + i, overrides)
  );
  const body = {
    data,
    meta: {
      page,
      limit,
      total,
      total_pages: Math.max(1, Math.ceil(total / limit)),
      correlation_id: `corr-page-${page}`,
    },
  };
  expect(contractErrors('listUsers', 200, body), 'listUsers OpenAPI').toEqual([]);
  return body;
}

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

export const failure = (code: string) => ({
  error: { code, message: SERVER_TEXT, retryable: statusRetryable(code) },
  meta: { correlation_id: `corr-${code}` },
});

const statusRetryable = (code: string) => code === 'SERVICE_UNAVAILABLE';

export function bulkSuccess(action: 'activate' | 'deactivate', ids: string[]) {
  const status = action === 'activate' ? 'active' : 'suspended';
  return {
    data: {
      batch_id: 'd0000000-0000-4000-8000-000000000009',
      entity_type: 'users',
      action,
      total_count: ids.length,
      success_count: ids.length,
      failure_count: 0,
      is_partial_failure: false,
      results: ids.map((id) => ({ id, status: 'SUCCEEDED', data: { id, status } })),
      succeeded_ids: ids,
      failed_ids: [],
    },
    meta: { correlation_id: 'corr-bulk-1', timestamp: '2026-12-05T00:00:00.000Z' },
  };
}

export function hold() {
  const waiting: ((respond: (route: Route) => Promise<void>) => void)[] = [];
  return {
    count: () => waiting.length,
    handler: async (route: Route) => {
      const respond = await new Promise<(route: Route) => Promise<void>>((resolve) =>
        waiting.push(resolve)
      );
      return respond(route);
    },
    release: (index: number, respond: (route: Route) => Promise<void>) => waiting[index](respond),
  };
}

export async function buildPageScript(): Promise<string> {
  const webRoot = resolve(process.cwd());
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `user-list-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import UsersSettingsPage from '../../src/app/settings/users/page';
import { AuthProvider } from '../../src/context/AuthContext';
createRoot(document.getElementById('root')!).render(
  <AuthProvider><UsersSettingsPage /></AuthProvider>
);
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

export interface UserListHarness {
  lists: Query[];
  writes: string[];
  listHandler: (route: Route, q: Query) => Promise<void>;
  writeHandler: ((route: Route) => Promise<void>) | null;
  open: (page: Page) => Promise<unknown>;
  status: (page: Page) => ReturnType<Page['getByTestId']>;
  allow: (page: Page, ...codes: number[]) => void;
}

export function userListHarness(): UserListHarness {
  let script = '';
  const problems = new WeakMap<Page, string[]>();
  const allowed = new WeakMap<Page, number[]>();

  const h: UserListHarness = {
    lists: [],
    writes: [],
    listHandler: (route, q) => reply(route, 200, pageFor(q, 45)),
    writeHandler: null,
    open: (page) => page.addScriptTag({ content: script }),
    status: (page) => page.getByTestId('users-page-status'),
    allow: (page, ...codes) => allowed.get(page)!.push(...codes),
  };

  test.beforeAll(async () => {
    script = await buildPageScript();
  });

  test.beforeEach(async ({ page }) => {
    const seen: string[] = [];
    problems.set(page, seen);
    allowed.set(page, []);
    h.lists = [];
    h.writes = [];
    h.writeHandler = null;
    h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45));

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
      const ok = allowed.get(page)!.includes(response.status());
      if (response.status() >= 400 && !ok) {
        seen.push(`HTTP ${response.status()}: ${response.url()}`);
      }
    });

    for (const path of ['/', SCREEN]) {
      await page.route(`${ORIGIN}${path}`, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="vi"><head><title>Quản lý người dùng</title></head><body><div id="root"></div></body></html>',
        })
      );
    }

    await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === LIST && request.method() === 'GET') {
        const q = Object.fromEntries(url.searchParams);
        h.lists.push(q);
        return h.listHandler(route, q);
      }
      if (url.pathname === '/api/v1/invitations' && request.method() === 'GET') {
        // The invitations tab badge reads the pending count up front.
        return reply(route, 200, {
          data: [],
          meta: { total: 0, page: 1, limit: 1, correlation_id: 'invite-count' },
        });
      }
      if (url.pathname === '/api/v1/me' && request.method() === 'GET') {
        return reply(route, 200, { data: { id: SELF, role: 'OWNER', custom_role_id: null } });
      }
      if (url.pathname === '/api/v1/roles' && request.method() === 'GET') {
        return reply(route, 200, {
          data: {
            roles: [
              {
                id: 'r-owner',
                code: 'OWNER',
                is_system: true,
                permissions: [{ code: 'iam:manage_users' }],
              },
            ],
          },
          meta: { correlation_id: 'corr-roles' },
        });
      }
      if (
        request.method() === 'GET' &&
        (url.pathname === '/api/v1/branches' || url.pathname === '/api/v1/warehouses')
      ) {
        return reply(route, 200, {
          success: true,
          data: url.pathname.endsWith('/branches') ? { branches: [], can_edit: true } : [],
          meta: {
            correlation_id: 'scope-list-empty',
            page: Number(url.searchParams.get('page')),
            limit: Number(url.searchParams.get('limit')),
            total: 0,
          },
        });
      }
      if (url.pathname === BULK && request.method() === 'POST') {
        const payload = request.postDataJSON() as {
          action: 'activate' | 'deactivate';
          ids: string[];
        };
        h.writes.push(`POST ${BULK} ${payload.action} ${payload.ids.join(',')}`);
        if (h.writeHandler) return h.writeHandler(route);
        return reply(route, 200, bulkSuccess(payload.action, payload.ids));
      }
      const body = request.postData();
      h.writes.push(`${request.method()} ${url.pathname}${body ? ` ${body}` : ''}`);
      if (h.writeHandler) return h.writeHandler(route);
      return reply(route, 200, { data: {}, meta: { correlation_id: 'corr-write-1' } });
    });

    await page.goto(`${ORIGIN}${SCREEN}`);
    await page.evaluate(
      ([self, token]) => {
        localStorage.setItem('shipde_token', token);
        localStorage.setItem(
          'shipde_user',
          JSON.stringify({ id: self, role: 'OWNER', full_name: 'Chủ shop mẫu' })
        );
        localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
      },
      [SELF, TOKEN]
    );
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)).toEqual([]);
    await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
  });

  return h;
}
