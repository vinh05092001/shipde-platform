import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const origin = 'http://export-history.test';
const token = 'history-session-fixture';
const exportId = '9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6d';
const downloadPath = `/api/v1/exports/${exportId}/download`;
const row = {
  id: exportId,
  resource: 'users',
  format: 'csv',
  status: 'completed',
  created_at: '2026-12-06T08:00:00Z',
  succeeded_rows: 2,
  failed_rows: 1,
  download_url: downloadPath,
  file_name: 'users-test.csv',
};
let script: string;

test.beforeAll(() => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const entry = resolve(cache, `export-history-${process.pid}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import ExportsSettingsPage from '../../src/app/settings/exports/page';
createRoot(document.getElementById('root')!).render(<ExportsSettingsPage />);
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
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(origin)}`,
      ],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
});

function result(items: unknown[], next_cursor: string | null = null) {
  return { json: { data: { items, next_cursor } } };
}

async function open(
  page: Page,
  respond: (url: URL, route: Route) => Promise<void>,
  permissions = ['iam:manage_users', 'iam:shop_config']
) {
  const requests: URL[] = [];
  await page.addInitScript((session) => localStorage.setItem('shipde_token', session), token);
  await page.route(`${origin}/settings/exports`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Lịch sử xuất dữ liệu</title></head><body><main id="root"></main></body></html>',
    })
  );
  await page.route(`${origin}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: { role: 'OPS_CSKH', custom_role_id: null } } })
  );
  await page.route(`${origin}/api/v1/roles`, (route) =>
    route.fulfill({
      json: {
        data: {
          roles: [
            {
              code: 'OPS_CSKH',
              is_system: true,
              permissions: permissions.map((code) => ({ code })),
            },
          ],
        },
      },
    })
  );
  await page.route(`${origin}/api/v1/exports**`, async (route) => {
    const request = route.request();
    expect(request.headers().authorization).toBe(`Bearer ${token}`);
    const url = new URL(request.url());
    requests.push(url);
    await respond(url, route);
  });
  await page.goto(`${origin}/settings/exports`);
  await page.addScriptTag({ content: script });
  return requests;
}

test('history renders statuses, filters server results, and requests a bound cursor', async ({
  page,
}) => {
  const requests = await open(page, (url, route) => {
    if (url.searchParams.has('cursor')) {
      return route.fulfill(
        result([{ ...row, id: '9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6e', status: 'failed' }])
      );
    }
    if (url.searchParams.has('resource')) return route.fulfill(result([]));
    return route.fulfill(result([row], 'opaque+cursor='));
  });
  await expect(page.getByText('Hoàn tất')).toBeVisible();
  await expect(page.getByText('1 lỗi')).toBeVisible();
  await page.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(page.getByText('Thất bại')).toBeVisible();
  expect(requests.map((url) => url.searchParams.get('cursor'))).toEqual([null, 'opaque+cursor=']);
  await page.getByLabel('Loại dữ liệu').selectOption('warehouses');
  await expect(page.getByText('Không có lượt xuất cho loại dữ liệu này.')).toBeVisible();
  expect(requests.at(-1)?.search).toBe('?limit=20&resource=warehouses');
});

test('both permitted launchers open the existing CSV dialogs and their close refreshes history', async ({
  page,
}) => {
  const requests = await open(page, (_url, route) => route.fulfill(result([])));
  await page.getByRole('button', { name: 'Xuất danh sách người dùng' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Xuất danh sách người dùng' })).toBeFocused();
  await expect.poll(() => requests.length).toBe(2);
  await page.getByRole('button', { name: 'Xuất danh sách kho' }).click();
  await expect(page.getByRole('dialog').getByText('Xuất danh sách kho (CSV)')).toBeVisible();
});

test('a successful export refreshes the history while the dialog is still open', async ({
  page,
}) => {
  let exported = false;
  const requests = await open(page, (url, route) => {
    if (route.request().method() === 'POST') {
      exported = true;
      return route.fulfill({
        status: 201,
        json: {
          data: {
            ...row,
            merchant_id: 'm-1',
            user_id: 'u-1',
            total_rows: 3,
            processed_rows: 3,
            succeeded_rows: 3,
            failed_rows: 0,
            rule_version: 'export-rules-v1',
            row_results: [],
            completed_at: '2026-12-06T08:00:01Z',
          },
          meta: { correlation_id: 'corr-ok' },
        },
      });
    }
    return route.fulfill(result(exported ? [row] : []));
  });
  await expect(page.getByText('Chưa có lượt xuất dữ liệu.')).toBeVisible();
  await page.getByRole('button', { name: 'Xuất danh sách người dùng' }).click();
  await page
    .getByTestId('user-export-dialog')
    .getByRole('button', { name: 'Xuất CSV', exact: true })
    .click();
  // The history behind the open dialog is reloaded once the job exists, without a page reload.
  await expect
    .poll(() => requests.filter((url) => url.pathname === '/api/v1/exports').length)
    .toBeGreaterThanOrEqual(3);
  await page.keyboard.press('Escape');
  await expect(page.getByText('Chưa có lượt xuất dữ liệu.')).toHaveCount(0);
  await expect(page.getByText('Hoàn tất').first()).toBeVisible();
});

test('history retries from the first page and hides data when later access is refused', async ({
  page,
}) => {
  let count = 0;
  await open(
    page,
    (url, route) => {
      count += 1;
      if (count === 1) return route.fulfill({ status: 503, json: {} });
      if (url.searchParams.has('cursor')) return route.fulfill({ status: 403, json: {} });
      return route.fulfill(result([row], 'next'));
    },
    []
  );
  await expect(page.getByText('Không tải được lịch sử xuất dữ liệu.')).toBeVisible();
  await page.getByRole('button', { name: 'Tải lại lịch sử' }).click();
  await expect(page.getByText('Hoàn tất')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xuất danh sách người dùng' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(page.getByText('Bạn không có quyền xem lịch sử xuất dữ liệu.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('authorized CSV is downloaded from the client-built route and JSON is refused', async ({
  page,
}) => {
  let valid = false;
  const requests = await open(page, (url, route) => {
    if (url.pathname === downloadPath) {
      return valid
        ? route.fulfill({ contentType: 'text/csv; charset=utf-8', body: 'status\r\nactive\r\n' })
        : route.fulfill({ json: { error: 'unexpected' } });
    }
    return route.fulfill(
      result([
        row,
        {
          ...row,
          id: '9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6f',
          download_url: '/other',
        },
      ])
    );
  });
  const download = page.getByRole('button', { name: /Tải CSV/ });
  await expect(download).toHaveCount(1);
  await download.click();
  await expect(page.getByText('Chưa tải được tệp. Thử tải lại sau ít phút.')).toBeVisible();
  valid = true;
  const saved = page.waitForEvent('download');
  await download.click();
  expect((await saved).suggestedFilename()).toBe('users-test.csv');
  expect(requests.map((url) => url.pathname)).toEqual([
    '/api/v1/exports',
    downloadPath,
    downloadPath,
  ]);
});

test('changing the stored session clears the old table and download controls', async ({ page }) => {
  await open(page, (_url, route) => route.fulfill(result([row])));
  await expect(page.getByText('Hoàn tất')).toBeVisible();
  await page.evaluate(() => {
    localStorage.removeItem('shipde_token');
    window.dispatchEvent(new StorageEvent('storage', { key: 'shipde_token', newValue: null }));
  });
  await expect(page.getByText('Vui lòng đăng nhập để xem lịch sử xuất dữ liệu.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Tải CSV/ })).toHaveCount(0);
});

test('history has no automated accessibility violations on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, (_url, route) => route.fulfill(result([row])));
  await expect(page.getByText('Hoàn tất')).toBeVisible();
  const findings = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(findings.violations).toEqual([]);
});
