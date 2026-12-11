import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { openPeriod } from './settlement-periods-fixtures';

const ORIGIN = 'http://open-period.test';
const ACCOUNT = openPeriod.carrier_account_id;
const INPUT = { carrier_account_id: ACCOUNT, period_start: '2026-12-01', period_end: '2026-12-31' };
const meta = { correlation_id: 'create-fixture' };
let script: string;

test.beforeAll(async () => {
  const { build } = createRequire(resolve('package.json'))('esbuild');
  const result = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { SettlementPeriodsScreen } from './src/features/settlement-periods/SettlementPeriodsScreen';
      createRoot(document.getElementById('root')).render(
        <main><h1>Kỳ đối soát</h1><SettlementPeriodsScreen token="fixture"
          canOpen={location.search !== '?readonly'} onSession={() => {}} /></main>);`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    platform: 'browser',
    write: false,
    tsconfig: resolve('tsconfig.json'),
    define: {
      'process.env': '{}',
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(ORIGIN),
      'process.env.NODE_ENV': '"test"',
    },
  });
  script = result.outputFiles[0].text;
});

async function mount(page: Page, replies: number[], canOpen = true) {
  let writes = 0;
  let reads = 0;
  let created = false;
  const keys: string[] = [];
  await page.clock.setFixedTime(new Date('2026-11-30T18:00:00Z')); // Dec 1 in Vietnam.
  await page.route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><title>Kỳ đối soát</title><div id="root"></div></html>',
      });
    if (pathname === '/api/v1/carrier-accounts/options')
      return route.fulfill({
        json: {
          data: [
            {
              id: ACCOUNT,
              carrier_code: 'GHN',
              alias: 'GHN Hà Nội',
              environment: 'sandbox',
              permission_profile: 'OBSERVE',
              status: 'ACTIVE',
              warehouse_id: null,
            },
          ],
          meta,
        },
      });
    if (pathname === '/api/v1/audit-periods' && route.request().method() === 'GET') {
      reads += 1;
      return route.fulfill({
        json: {
          data: created ? [{ ...openPeriod, ...INPUT }] : [],
          meta: { ...meta, page: 1, page_size: 50 },
        },
      });
    }
    if (pathname === '/api/v1/audit-periods' && route.request().method() === 'POST') {
      const status = replies[writes++] ?? 500;
      keys.push(route.request().headers()['idempotency-key']);
      expect(route.request().postDataJSON()).toEqual(INPUT);
      if (status === 201) created = true;
      return route.fulfill({
        status,
        json: created
          ? { data: { ...openPeriod, ...INPUT }, meta }
          : {
              error: {
                code: status === 409 ? 'PERIOD_OVERLAP' : 'SERVICE_UNAVAILABLE',
                message: 'PRIVATE-SERVER-TEXT',
              },
              meta,
            },
      });
    }
    return route.abort();
  });
  await page.goto(ORIGIN + (canOpen ? '/' : '/?readonly'));
  await page.addScriptTag({ content: script });
  return { count: () => writes, reads: () => reads, keys };
}

const name = 'Mở kỳ đối soát';
async function openForm(page: Page) {
  await expect(page.getByTestId('periods-empty')).toBeVisible();
  await page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name, exact: true });
  await dialog.getByLabel('Tài khoản hãng').selectOption(ACCOUNT);
  return dialog;
}

test('opens a period, reloads page one, and returns focus; dialog is axe clean', async ({
  page,
}) => {
  const calls = await mount(page, [201]);
  const dialog = await openForm(page);
  await expect(dialog.getByLabel('Ngày bắt đầu')).toHaveValue(INPUT.period_start);
  await expect(dialog.getByLabel('Ngày kết thúc')).toHaveValue(INPUT.period_end);
  await expect(dialog.getByRole('option', { name: /GHN Hà Nội/ })).toHaveCount(1);
  await expect(dialog).not.toContainText(ACCOUNT);
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual(
    []
  );
  await dialog.getByRole('button', { name: 'Mở kỳ', exact: true }).click();
  await expect(page.getByText('Đã mở kỳ đối soát.', { exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /01\/12\/2026.*31\/12\/2026/ })).toBeVisible();
  await expect(page.getByRole('button', { name, exact: true })).toBeFocused();
  expect(calls.reads()).toBe(2);
  expect(calls.keys).toEqual([expect.stringMatching(/^web-period-[0-9a-f]{32}$/)]);
});

test('keeps the key on an uncertain answer, then shows fixed overlap copy', async ({ page }) => {
  const calls = await mount(page, [503, 409]);
  const dialog = await openForm(page);
  await dialog.getByRole('button', { name: 'Mở kỳ', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Chưa xác nhận được kết quả.');
  await dialog.getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Kỳ này trùng với một kỳ đã có của tài khoản hãng.'
  );
  await expect(page.getByText('PRIVATE-SERVER-TEXT')).toHaveCount(0);
  await expect(dialog.getByLabel('Ngày kết thúc')).toHaveValue(INPUT.period_end);
  expect(calls.count()).toBe(2);
  expect(calls.keys[1]).toBe(calls.keys[0]);
});

test('rejects reversed or too long ranges without sending a POST', async ({ page }) => {
  const calls = await mount(page, []);
  const dialog = await openForm(page);
  const end = dialog.getByLabel('Ngày kết thúc');
  await end.fill('2026-11-30');
  const submit = dialog.getByRole('button', { name: 'Mở kỳ', exact: true });
  await submit.click();
  await expect(dialog.getByRole('alert')).toHaveText(
    'Ngày kết thúc không được trước ngày bắt đầu.'
  );
  await expect(end).toBeFocused();
  await end.fill('2027-12-01'); // 366 inclusive dates.
  await submit.click();
  await expect(dialog.getByRole('alert')).toHaveText('Kỳ đối soát không được quá 365 ngày.');
  expect(calls.count()).toBe(0);
});

test('does not show create without the audit grant', async ({ page }) => {
  await mount(page, [], false);
  await expect(page.getByTestId('periods-empty')).toBeVisible();
  await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
});
