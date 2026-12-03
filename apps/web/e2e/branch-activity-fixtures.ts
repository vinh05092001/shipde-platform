import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';
import type { BranchActivityItem } from '@shipde/contracts';

// FEAT-COM-07 Slice B harness. The real branch settings page and history panel run in the browser;
// the API answers through page.route, so no app server or shared service is used.
export const ORIGIN = 'http://branch.test';
export const BRANCH_A = '11111111-aaaa-4bbb-8ccc-000000000001';
export const BRANCH_B = '11111111-aaaa-4bbb-8ccc-000000000002';
export const ACTOR = '7a2d2c2f-1111-4222-8333-955555555555';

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

export const event = (n: number, over: Partial<BranchActivityItem> = {}): BranchActivityItem => ({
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

export const page1 = (items: BranchActivityItem[], next: string | null, correlation = 'get-1') => ({
  json: {
    success: true,
    data: { items, next_cursor: next },
    meta: { correlation_id: correlation },
  },
});
export const failure = (status: number, code: string, correlation: string) => ({
  status,
  json: {
    success: false,
    error: { code, message: 'unsafe backend diagnostic', retryable: false },
    meta: { correlation_id: correlation },
  },
});

/** Bundle the real branch settings page with its auth provider for the stubbed browser. */
export async function bundleBranchesPage(): Promise<string> {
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
  return bundle.outputFiles[0].text as string;
}

// Fails the test on page errors, console errors, foreign requests or undeclared HTTP errors.
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();
export const allow = (page: Page, ...statuses: number[]) =>
  problems.get(page)!.allowed.push(...statuses);

type Handler = (route: Route, cursor: string | null) => unknown;
export async function open(page: Page, handler: Handler, name = 'Kho Tổng') {
  await page.route('**/api/v1/branches/*/activity*', (route) =>
    handler(route, new URL(route.request().url()).searchParams.get('cursor'))
  );
  await page.getByRole('button', { name: `Lịch sử hoạt động ${name}` }).click();
  return page.getByTestId('branch-activity-panel');
}

/** Install the runtime guard, stub the branch list and mount the page as a read-only reader. */
export async function mountBranches(page: Page, script: string) {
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
  // The list is server-paged (FEAT-COM-02 B3): answer the page and limit that were asked for.
  await page.route('**/api/v1/branches?*', (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        success: true,
        data: {
          branches: [
            branch(BRANCH_A, 'Kho Tổng', true),
            branch(BRANCH_B, 'Chi nhánh Hà Nội', false),
          ],
          can_edit: false,
        },
        meta: {
          correlation_id: 'branch-list',
          total: 2,
          page: Number(query.get('page')),
          limit: Number(query.get('limit')),
        },
      },
    });
  });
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
}

export const problemsOf = (page: Page) => problems.get(page)?.list ?? [];
