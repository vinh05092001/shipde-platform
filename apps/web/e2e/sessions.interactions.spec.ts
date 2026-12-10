import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

const origin = 'http://sessions.test';
const agent = 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36';
const current = {
  session_id: 'current',
  device_id: 'web-session',
  device_model: 'Máy hiện tại',
  user_agent: null,
  ip_address: null,
  is_current: true,
  status: 'ACTIVE',
  created_at: '2026-12-06T00:00:00Z',
  last_active_at: '2026-12-06T00:10:00Z',
};
const other = {
  ...current,
  session_id: 'remote',
  device_model: null,
  user_agent: agent,
  is_current: false,
};
let script: string;

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {SessionsTab} from './src/components/sessions/SessionsTab';
      import {AuthProvider} from './src/context/AuthContext';
      createRoot(document.getElementById('root')).render(<AuthProvider><SessionsTab authToken="fixture" apiUrl="${origin}"/></AuthProvider>);`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"test"', 'process.env': '{}' },
  });
  script = result.outputFiles[0].text;
});

test('filters devices, confirms the selected session and preserves the current device on bulk sign-out', async ({
  page,
}) => {
  const problems: string[] = [];
  const writes: string[] = [];
  let releaseBulk = () => {};
  const bulkResponse = new Promise<void>((resolve) => {
    releaseBulk = resolve;
  });
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    if (url === origin + '/sessions')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><title>Phiên đăng nhập</title><main id="root"></main></html>',
      });
    if (url === origin + '/api/v1/sessions' && method === 'GET')
      return route.fulfill({
        json: {
          data: [
            other,
            current,
            { ...other, session_id: 'tablet', device_model: 'Máy tính bảng', user_agent: null },
          ],
        },
      });
    if (url === origin + '/api/v1/sessions/remote' && method === 'DELETE') {
      writes.push('remote');
      return route.fulfill({
        json: { session_id: 'remote', status: 'REVOKED', message: 'internal diagnostic' },
      });
    }
    if (url === origin + '/api/v1/sessions/revoke-all' && method === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ include_current: false });
      writes.push('others');
      await bulkResponse;
      return route.fulfill({ json: { revoked_count: 1 } });
    }
    problems.push(method + ' ' + url);
    return route.abort();
  });
  await page.goto(origin + '/sessions');
  await page.addScriptTag({ content: script });
  const currentCard = page.getByTestId('current-session-card');
  await expect(currentCard).toContainText('Máy hiện tại');
  const search = page.getByRole('textbox', { name: 'Tìm thiết bị' });
  await search.fill('Chrome');
  await expect(page.getByText('Máy tính bảng', { exact: true })).toBeVisible();
  await search.press('Enter');
  await expect(page.getByText('Máy tính bảng', { exact: true })).toHaveCount(0);
  await expect(page.getByText(agent)).toHaveCount(0);
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  const revoke = page.getByRole('button', { name: 'Thu hồi phiên (Chrome trên Windows)' });
  await revoke.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Chrome trên Windows');
  await dialog.getByRole('button', { name: 'Hủy' }).click();
  await expect(revoke).toBeFocused();
  expect(writes).toEqual([]);
  await revoke.press('Enter');
  await dialog.getByRole('button', { name: 'Thu hồi phiên', exact: true }).click();
  await page.getByRole('radio', { name: /Đã thu hồi/ }).check();
  await expect(page.getByRole('row').filter({ hasText: 'Chrome trên Windows' })).toContainText(
    'Đã thu hồi'
  );
  await expect(page.getByText('Máy tính bảng', { exact: true })).toHaveCount(0);
  await expect(currentCard).toBeVisible();
  await page.getByTestId('revoke-all-button').click();
  await expect(dialog.getByRole('checkbox')).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Đăng xuất các phiên khác', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Đóng hộp thoại xác nhận' })).toBeDisabled();
  await expect(dialog.getByTestId('confirm-revoke-all-button')).toBeDisabled();
  await expect(dialog.locator('.animate-spin')).toBeVisible();
  releaseBulk();
  await expect(dialog).toHaveCount(0);
  await expect(currentCard).toBeVisible();
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  const allClear = page.getByTestId('empty-remote-sessions');
  await expect(allClear).toBeVisible();
  await expect(allClear).toContainText('Không có phiên khác đang hoạt động');
  await expect(page.getByRole('row').filter({ hasText: 'Chrome trên Windows' })).toContainText(
    'Đã thu hồi'
  );
  await expect(page.getByText('internal diagnostic')).toHaveCount(0);
  expect(writes).toEqual(['remote', 'others']);
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
    ).violations
  ).toEqual([]);
  expect(problems).toEqual([]);
});
