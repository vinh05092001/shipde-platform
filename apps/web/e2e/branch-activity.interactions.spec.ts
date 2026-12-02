import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { BranchActivityItem } from '@shipde/contracts';

// FEAT-COM-07 Slice B. The real branch settings page and history panel run in the browser; the
// API answers through page.route, so no app server or shared service is used.
const ORIGIN = 'http://branch.test';
const BRANCH_A = '11111111-aaaa-4bbb-8ccc-000000000001';
const BRANCH_B = '11111111-aaaa-4bbb-8ccc-000000000002';
const ACTOR = '7a2d2c2f-1111-4222-8333-955555555555';

const branch = (id: string, name: string, is_default: boolean) => ({
  id,
  merchant_id: '22222222-aaaa-4bbb-8ccc-000000000001',
  name,
  code: name.slice(0, 3).toUpperCase(),
  address: null,
  phone: null,
  is_default,
  status: 'ACTIVE',
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
});

const event = (n: number, over: Partial<BranchActivityItem> = {}): BranchActivityItem => ({
  id: `6f1c1b1e-1111-4222-8333-9444444444${String(n).padStart(2, '0')}`,
  action: 'BRANCH_DEACTIVATED',
  actor_id: ACTOR,
  occurred_at: '2026-12-01T17:30:05.000Z',
  correlation_id: `origin-${n}`,
  before: { status: 'ACTIVE' },
  after: { status: 'INACTIVE' },
  change: 'recorded',
  protected_changes: false,
  ...over,
});

const page1 = (items: BranchActivityItem[], next: string | null, correlation = 'get-1') => ({
  json: {
    success: true,
    data: { items, next_cursor: next },
    meta: { correlation_id: correlation },
  },
});
const failure = (status: number, code: string, correlation: string) => ({
  status,
  json: {
    success: false,
    error: { code, message: 'unsafe backend diagnostic', retryable: false },
    meta: { correlation_id: correlation },
  },
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/settings/branches/page';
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
  script = bundle.outputFiles[0].text;
});

// Fails the test on page errors, console errors, foreign requests or undeclared HTTP errors.
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();
const allow = (page: Page, ...statuses: number[]) => problems.get(page)!.allowed.push(...statuses);

type Handler = (route: Route, cursor: string | null) => unknown;
async function open(page: Page, handler: Handler, name = 'Kho Tổng') {
  await page.route('**/api/v1/branches/*/activity*', (route) =>
    handler(route, new URL(route.request().url()).searchParams.get('cursor'))
  );
  await page.getByRole('button', { name: `Lịch sử hoạt động ${name}` }).click();
  return page.getByTestId('branch-activity-panel');
}

test.beforeEach(async ({ page }) => {
  const state = { list: [] as string[], allowed: [] as number[] };
  problems.set(page, state);
  page.on('pageerror', (error) => state.list.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      state.list.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== ORIGIN) {
      state.list.push(`unexpected request: ${url.href}`);
    }
  });
  page.on('response', (response) => {
    const status = response.status();
    if (status >= 400 && !state.allowed.includes(status)) {
      state.list.push(`unexpected HTTP ${status}: ${response.url()}`);
    }
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route('**/api/v1/branches', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          branches: [
            branch(BRANCH_A, 'Kho Tổng', true),
            branch(BRANCH_B, 'Chi nhánh Hà Nội', false),
          ],
          can_edit: false,
        },
      },
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'u1', role: 'OPS_CSKH', full_name: 'Đọc' })
    );
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'ui-test-session');
  });
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId(`branch-item-${BRANCH_A}`)).toBeVisible();
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)?.list ?? []).toEqual([]);
});

test('AC-COM-07-10: a read-only reader sees the recorded change and returns to the list', async ({
  page,
}) => {
  let auth = '';
  const panel = await open(page, (route) => {
    auth = route.request().headers()['authorization'] ?? '';
    return route.fulfill(
      page1(
        [
          event(1),
          event(2, {
            action: 'BRANCH_UPDATED',
            actor_id: null,
            correlation_id: null,
            before: null,
            after: null,
            change: 'unavailable',
          }),
          event(3, {
            action: 'BRANCH_UPDATED',
            before: null,
            after: null,
            change: 'protected',
            protected_changes: true,
          }),
        ],
        null,
        'read-correlation'
      )
    );
  });
  expect(auth).toBe('Bearer ui-test-session');
  await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();
  const first = panel.getByTestId(`activity-entry-${event(1).id}`);
  await expect(first).toContainText('Tạm ngưng chi nhánh');
  await expect(first).toContainText(ACTOR);
  await expect(first).toContainText('02/12/2026');
  await expect(first).toContainText('00:30:05');
  await expect(first).toContainText('Đang hoạt động');
  await expect(first).toContainText('origin-1');
  await expect(panel).toContainText('Không có bằng chứng người thực hiện');
  await expect(panel).toContainText('Không có mã tra cứu được ghi nhận');
  await expect(panel).toContainText('Thay đổi các trường được bảo vệ');
  await expect(panel).toContainText('read-correlation');
  await expect(panel.getByRole('button', { name: 'Tải thêm' })).toHaveCount(0);
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="branch-activity-panel"]').analyze())
      .violations
  ).toEqual([]);
  await panel.getByRole('button', { name: 'Đóng lịch sử' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lịch sử hoạt động Kho Tổng' })).toBeFocused();
});

test('AC-COM-07-11: loading, empty and first-page failure with retry', async ({ page }) => {
  allow(page, 503);
  let calls = 0;
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const panel = await open(page, async (route) => {
    calls++;
    if (calls === 1) {
      await held;
      return route.fulfill(failure(503, 'SERVICE_UNAVAILABLE', 'fail-correlation'));
    }
    return route.fulfill(page1([], null));
  });
  await expect(panel.getByTestId('activity-loading')).toBeVisible();
  release();
  await expect(panel.getByTestId('activity-error')).toContainText('fail-correlation');
  await expect(panel).not.toContainText('unsafe backend diagnostic');
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(panel.getByTestId('activity-empty')).toBeVisible();
  expect(calls).toBe(2);
});

test('AC-COM-07-11: a malformed envelope is not shown as history', async ({ page }) => {
  const panel = await open(page, (route) =>
    route.fulfill({
      json: {
        success: true,
        data: { items: [{ id: 'x' }], next_cursor: null },
        meta: { correlation_id: 'bad-shape' },
      },
    })
  );
  await expect(panel.getByTestId('activity-error')).toContainText('bad-shape');
  await expect(panel.getByRole('listitem')).toHaveCount(0);
});

test('AC-COM-07-11: a late answer for the previous branch never appears', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let delivered!: () => void;
  const answered = new Promise<void>((done) => (delivered = done));
  const panel = await open(page, async (route) => {
    if (route.request().url().includes(BRANCH_A)) {
      await held;
      // The panel may already have aborted this request; deliver the late answer anyway.
      await route.fulfill(page1([event(1)], null)).catch(() => undefined);
      return delivered();
    }
    return route.fulfill(page1([event(9, { correlation_id: 'origin-b' })], null));
  });
  await page.getByRole('button', { name: 'Lịch sử hoạt động Chi nhánh Hà Nội' }).click();
  await expect(panel).toContainText('origin-b');
  release();
  await answered;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  await expect(panel).toContainText('Chi nhánh Hà Nội');
  await expect(panel).not.toContainText('origin-1');
});

test('AC-COM-07-12: a failed load-more keeps entries and retries the same cursor', async ({
  page,
}) => {
  allow(page, 500);
  const cursors: (string | null)[] = [];
  const panel = await open(page, (route, cursor) => {
    cursors.push(cursor);
    if (!cursor) return route.fulfill(page1([event(1), event(2)], 'cursor-2'));
    if (cursors.length === 2) return route.fulfill(failure(500, 'INTERNAL', 'more-correlation'));
    return route.fulfill(page1([event(2), event(3)], null, 'get-3'));
  });
  await panel.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(panel.getByTestId('activity-more-error')).toContainText('more-correlation');
  await expect(panel).not.toContainText('unsafe backend diagnostic');
  await expect(panel.getByRole('listitem')).toHaveCount(2);
  await panel.getByRole('button', { name: 'Thử tải thêm lại' }).click();
  await expect(panel.getByRole('listitem')).toHaveCount(3);
  await expect(panel.getByTestId('activity-more-error')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /Tải thêm/ })).toHaveCount(0);
  expect(cursors).toEqual([null, 'cursor-2', 'cursor-2']);
});

test('AC-COM-07-12: an invalid continuation restarts at the first page', async ({ page }) => {
  allow(page, 400);
  const cursors: (string | null)[] = [];
  const panel = await open(page, (route, cursor) => {
    cursors.push(cursor);
    if (cursor) return route.fulfill(failure(400, 'VALIDATION_ERROR', 'cursor-correlation'));
    return route.fulfill(page1([event(1)], cursors.length === 1 ? 'stale' : null));
  });
  await panel.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(panel).toContainText('lịch sử đã được tải lại từ hoạt động mới nhất');
  await expect(panel.getByRole('listitem')).toHaveCount(1);
  expect(cursors).toEqual([null, 'stale', null]);
});

for (const [status, code, testId] of [
  [403, 'FORBIDDEN', 'activity-forbidden'],
  [404, 'BRANCH_NOT_FOUND', 'activity-not_found'],
] as const) {
  test(`AC-COM-07-12: ${status} while paging clears history and offers the branch list`, async ({
    page,
  }) => {
    allow(page, status);
    const panel = await open(page, (route, cursor) =>
      route.fulfill(
        cursor ? failure(status, code, `denied-${status}`) : page1([event(1)], 'cursor-2')
      )
    );
    await expect(panel.getByRole('listitem')).toHaveCount(1);
    await panel.getByRole('button', { name: 'Tải thêm' }).click();
    await expect(panel.getByTestId(testId)).toContainText(`denied-${status}`);
    await expect(panel.getByRole('listitem')).toHaveCount(0);
    await expect(panel).not.toContainText('origin-1');
    await expect(panel).not.toContainText('unsafe backend diagnostic');
    await panel.getByRole('button', { name: 'Quay lại danh sách chi nhánh' }).click();
    await expect(panel).toHaveCount(0);
  });
}

test('AC-COM-07-12: SESSION_INVALID clears the session before sign-in', async ({ page }) => {
  allow(page, 401);
  const panel = await open(page, (route) =>
    route.fulfill({
      status: 401,
      json: {
        success: false,
        error: {
          code: 'SESSION_INVALID',
          message: 'unsafe backend diagnostic',
          retryable: false,
          next_action: 'LOGIN',
        },
        meta: { correlation_id: 'session-correlation' },
      },
    })
  );
  await expect(panel.getByTestId('activity-session')).toBeVisible();
  await expect(panel).not.toContainText('unsafe backend diagnostic');
  await panel.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});
