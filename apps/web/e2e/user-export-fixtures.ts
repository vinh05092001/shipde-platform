import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';
import type { ExportJobItem, ExportRowResult } from '@shipde/contracts';

// FEAT-COM-05 Slice B2a harness: bundles the real `/settings/users` page (`UsersSettingsPage`
// inside `AuthProvider`) on a stub origin. `/me` and `/roles` resolve `iam:manage_users` (never
// from the stored login user), `/api/v1/users` serves synthetic rows so we also verify page state
// stays intact, and every `/api/v1/exports` call is answered from a test queue.
export const ORIGIN = 'http://user-exports.test';
export const JOB_ID = '9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6d';
export const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SELF = '00000000-0000-4000-8000-000000000001';
const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;

export type Reply = Parameters<Route['fulfill']>[0] & { delayMs?: number };
export interface Seen {
  method: string;
  path: string;
  key?: string;
  auth?: string;
  body?: unknown;
}

const succeeded = (n: number): ExportRowResult[] =>
  Array.from({ length: n }, (_, i) => ({
    row_index: i + 1,
    entity_id: `33333333-aaaa-4bbb-8ccc-${String(i + 1).padStart(12, '0')}`,
    status: 'succeeded' as const,
  }));

const failedRows = (n: number, from: number): ExportRowResult[] =>
  Array.from({ length: n }, (_, i) => ({
    row_index: from + i + 1,
    status: 'failed' as const,
    error_code: 'ROW_EXPORT_ERROR',
    error_message: 'Không thể xuất bản ghi người dùng',
  }));

export function userJob(
  overrides: Partial<ExportJobItem> & { exported?: number; failed?: number } = {}
): ExportJobItem {
  const { exported = 3, failed = 0, ...rest } = overrides;
  return {
    id: JOB_ID,
    merchant_id: 'm-1',
    user_id: SELF,
    resource: 'users',
    format: 'csv',
    status: 'completed',
    total_rows: exported + failed,
    processed_rows: exported + failed,
    succeeded_rows: exported,
    failed_rows: failed,
    file_name: 'shipde_users_9c4d1b2a.csv',
    rule_version: 'export-rules-v1',
    row_results: [...succeeded(exported), ...failedRows(failed, exported)],
    created_at: '2026-12-06T08:00:00.000Z',
    completed_at: '2026-12-06T08:00:01.000Z',
    ...rest,
  };
}

export const created = (data: ExportJobItem, status = 201): Reply => ({
  status,
  json: { data, meta: { correlation_id: 'corr-ok', timestamp: '2026-12-06T08:00:01.000Z' } },
});

export const failure = (status: number, code: string, extra: object = {}): Reply => ({
  status,
  json: {
    error: { code, message: 'backend diagnostic 0900000001', retryable: status >= 500, ...extra },
    meta: { correlation_id: `corr-${status}` },
  },
});

export const maskedUsersCsv = (): Reply => ({
  status: 200,
  contentType: 'text/csv; charset=utf-8',
  body: '\uFEFFUser ID,Họ và tên,Email,Số điện thoại,Vai trò,Trạng thái,Ngày tạo\r\n33333333-aaaa-4bbb-8ccc-000000000001,Nhân viên Mẫu 1,u***1@example.test,090****001,OWNER,active,2026-12-01T08:00:00.000Z\r\n',
});

let script: string | undefined;
async function bundle(): Promise<string> {
  if (script) return script;
  const webRoot = resolve(process.cwd());
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `user-export-entry-${process.pid}-${Date.now()}.tsx`);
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
    script = execFileSync(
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
    return script;
  } finally {
    rmSync(entry, { force: true });
  }
}

export interface Harness {
  replies: Reply[];
  seen: Seen[];
  problems: string[];
  allowed: number[];
  aborted: string[];
  userListCalls: number;
}

export const launcher = (page: Page) =>
  page.getByRole('button', { name: 'Xuất danh sách người dùng', exact: true });

export const syntheticUsers = [
  {
    id: '33333333-aaaa-4bbb-8ccc-000000000001',
    full_name: 'Nhân viên Mẫu 1',
    email: 'user1@example.test',
    phone: '0900000001',
    role: 'OWNER',
    custom_role_id: null,
    custom_role: null,
    status: 'ACTIVE',
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
    carrier_account_scopes: [],
    created_at: '2026-12-01T08:00:00.000Z',
    last_active_at: null,
  },
  {
    id: '33333333-aaaa-4bbb-8ccc-000000000002',
    full_name: 'Nhân viên Mẫu 2',
    email: 'user2@example.test',
    phone: '0900000002',
    role: 'OPS_CSKH',
    custom_role_id: null,
    custom_role: null,
    status: 'SUSPENDED',
    store_scopes: ['store_01'],
    warehouse_scopes: ['wh_tanbinh'],
    carrier_account_scopes: [],
    created_at: '2026-12-02T08:00:00.000Z',
    last_active_at: null,
  },
];

/** Opens `/settings/users` with a synthetic session and optionally clicks the export launcher. */
export async function openHarness(page: Page, role = 'OWNER', open = true): Promise<Harness> {
  const h: Harness = {
    replies: [],
    seen: [],
    problems: [],
    allowed: [],
    aborted: [],
    userListCalls: 0,
  };
  page.on('requestfailed', (r) => h.aborted.push(new URL(r.url()).pathname));
  page.on('pageerror', (e) => h.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      h.problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.protocol !== 'blob:' && url.origin !== ORIGIN) h.problems.push(`foreign: ${r.url()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !h.allowed.includes(r.status()))
      h.problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Quản lý người dùng</title></head><body><main id="root"></main></body></html>',
    })
  );
  await page.route(`${ORIGIN}/api/v1/exports**`, async (route) => {
    const request = route.request();
    const headers = request.headers();
    h.seen.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      key: headers['idempotency-key'],
      auth: headers.authorization,
      body: request.method() === 'POST' ? request.postDataJSON() : undefined,
    });
    const reply = h.replies.shift() ?? failure(500, 'UNEXPECTED_CALL');
    const { delayMs, ...fulfill } = reply;
    if (delayMs) await new Promise((done) => setTimeout(done, delayMs));
    await route.fulfill(fulfill).catch(() => undefined);
  });
  await page.route(`${ORIGIN}/api/v1/users**`, (route) => {
    h.userListCalls += 1;
    return route.fulfill({
      json: {
        data: syntheticUsers,
        meta: {
          page: 1,
          limit: 20,
          total: syntheticUsers.length,
          total_pages: 1,
          correlation_id: 'corr-users-list',
        },
      },
    });
  });
  // The invitations tab badge reads the pending count up front.
  await page.route(`${ORIGIN}/api/v1/invitations**`, (route) =>
    route.fulfill({
      json: { data: [], meta: { total: 0, page: 1, limit: 1, correlation_id: 'invite-count' } },
    })
  );
  await page.route(`${ORIGIN}/api/v1/saved-views**`, (route) =>
    route.fulfill({
      json: { data: { items: [] }, meta: { correlation_id: 'corr-views' } },
    })
  );
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: { id: SELF, role, custom_role_id: null } } })
  );
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({
      json: {
        data: {
          roles: [
            {
              id: 'r-o',
              code: 'OWNER',
              is_system: true,
              permissions: [{ code: 'iam:manage_users' }],
            },
            {
              id: 'r-w',
              code: 'WAREHOUSE',
              is_system: true,
              permissions: [{ code: 'iam:shop_view' }],
            },
          ],
        },
        meta: { correlation_id: 'corr-roles' },
      },
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(
    ({ token, self, storedRole }) => {
      localStorage.setItem('shipde_token', token);
      localStorage.setItem('shipde_user', JSON.stringify({ id: self, role: storedRole }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm-1', name: 'Shop Mẫu' }));
    },
    { token: TOKEN, self: SELF, storedRole: role }
  );
  await page.addScriptTag({ content: await bundle() });
  if (!open) return h;
  await expect(page.getByTestId(`user-row-${syntheticUsers[0].id}`)).toBeVisible();
  await launcher(page).click();
  await expect(page.getByRole('dialog', { name: 'Xuất danh sách người dùng (CSV)' })).toBeVisible();
  return h;
}

/**
 * Answers the next fetch to `path` in the page with only a status line and headers: the body
 * starts but never finishes until the request is aborted, like a 403 whose body is still loading.
 */
export async function stallNextResponse(page: Page, method: string, path: string, status: number) {
  await page.evaluate(
    ({ method, url, status }) => {
      const real = window.fetch;
      const w = window as unknown as { stalled: number };
      w.stalled = 0;
      window.fetch = (input, init) => {
        const same = String(input) === url && (init?.method ?? 'GET') === method;
        if (!same || w.stalled > 0) return real(input, init);
        w.stalled += 1;
        let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            controller.enqueue(new TextEncoder().encode('{"error":{"code":"FORB'));
          },
        });
        init?.signal?.addEventListener('abort', () =>
          stream?.error(new DOMException('The operation was aborted.', 'AbortError'))
        );
        return Promise.resolve(
          new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
        );
      };
    },
    { method, url: `${ORIGIN}${path}`, status }
  );
  return () => page.evaluate(() => (window as unknown as { stalled: number }).stalled);
}
