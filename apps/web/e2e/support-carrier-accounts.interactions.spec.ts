import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, problems, registerLedgerHarness, serve } from './cod-ledger-harness';
import { carrierFixtureCss, SHOP } from './carrier-accounts-fixtures';

const account = 'b25b2e03-aa0c-4430-862e-18bf8e160483';
const command = '70af9652-1f58-4354-a216-21b4153b74e2';
const path = '/admin/shops/' + SHOP + '/carrier-accounts';
const meta = { correlation_id: command };
const shopName = 'Cửa hàng kiểm thử';
const expiresAt = '2026-12-12T02:05:00.000Z';
const supportContext = `Bạn đang kết nối thay cho cửa hàng ${shopName}`;
const connectedAccount = {
  id: account,
  alias: 'Kho A',
  carrier_code: 'GHTK',
  environment: 'production',
  permission_profile: 'OBSERVE',
  status: 'TESTING',
  health: 'UNKNOWN',
  scope: { shop_id: SHOP, warehouse_id: null },
  created_at: '2026-12-10T00:00:00Z',
};
registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import Shops from './src/app/admin/shops/page';
  import Support from './src/app/admin/shops/[id]/carrier-accounts/page';
  import { AuthProvider } from './src/context/AuthContext';
  const params = Promise.resolve({ id: '${SHOP}' });
  const root = createRoot(document.getElementById('root'));
  window.mountLedger = (at) => {
    history.replaceState(null, '', at);
    root.render(<AuthProvider>{at === '/admin/shops' ? <Shops /> : <Support params={params} />}</AuthProvider>);
  };
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (link?.pathname === '${path}') {
      event.preventDefault();
      window.mountLedger(link.pathname);
    }
  }, true);`);

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-12T01:00:00Z') });
  await page.evaluate(() =>
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'operator', role: 'PLATFORM_ADMIN' }))
  );
});

for (const width of [1440, 390])
  test('Admin carrier grant flow at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addStyleTag({ content: await carrierFixtureCss() });
    let connected = false,
      grant = 'READ_WRITE',
      rotations = 0;
    await serve(
      page,
      (url, route) => {
        const req = route.request();
        if (url.pathname === '/api/v1/admin/shops')
          return {
            json: {
              data: {
                shops: [
                  {
                    id: SHOP,
                    name: shopName,
                    code: 'QA',
                    status: 'active',
                    created_at: '2026-12-10T00:00:00Z',
                  },
                ],
                total: 1,
              },
            },
          };
        if (grant === 'expired') return failure(403, 'SUPPORT_ACCESS_REQUIRED');
        if (url.pathname.endsWith('/credential/rotate')) {
          expect(req.postDataJSON()).toEqual({ credential: { token: 'fixture-replacement' } });
          rotations++;
          return {
            json: { data: { id: account, status: 'TESTING', credential_version: 2 }, meta },
          };
        }
        if (url.pathname.endsWith('/test'))
          return { json: { data: { status: 'SUCCEEDED', error_code: null }, meta } };
        if (url.pathname.includes('/connect-result/'))
          return {
            json: {
              data: {
                resource_id: account,
                command_id: command,
                status: 'SUCCEEDED',
                result: {
                  account_status: 'ACTIVE',
                  checked_at: null,
                  latency_ms: 1,
                  error_code: null,
                  capabilities: ['AUTHENTICATE'],
                },
              },
              meta,
            },
          };
        if (req.method() === 'POST') {
          expect(req.postDataJSON()).toMatchObject({
            carrier_code: 'GHTK',
            permission_profile: 'OBSERVE',
            scope: { shop_id: SHOP, warehouse_id: null },
          });
          expect(req.headers()['idempotency-key']).toBeTruthy();
          connected = true;
          return {
            status: 202,
            json: { data: { resource_id: account, command_id: command, status: 'PENDING' }, meta },
          };
        }
        return {
          json: {
            data: connected ? [connectedAccount] : [],
            meta: {
              ...meta,
              can_write: grant === 'READ_WRITE',
              shop_name: shopName,
              grant_expires_at: expiresAt,
            },
          },
        };
      },
      { at: '/admin/shops', match: /\/api\/(?:v1\/)?admin\/shops/, me: { role: 'PLATFORM_ADMIN' } }
    );
    await page.getByRole('button', { name: 'Thao tác với Cửa hàng kiểm thử' }).click();
    const item = page.getByRole('menuitem', { name: 'Kết nối hãng thay shop' });
    await expect(item).toHaveAttribute('href', path);
    await item.click();
    const open = page.getByRole('button', { name: 'Kết nối tài khoản hãng' });
    const writeContext = `${supportContext} · Quyền hỗ trợ: Được thao tác · hết hạn lúc 09:05`;
    await expect(page.getByText(writeContext)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Chưa có tài khoản hãng' })).toBeVisible();
    await expect(page.locator('main')).not.toContainText(SHOP);
    expect(
      (
        await new AxeBuilder({ page })
          .include('main')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations.map((v) => v.id)
    ).toEqual([]);
    // Support staff connect by token only: no owner OTP tab and no OTP availability probe.
    await open.click();
    const wizard = page.getByRole('dialog');
    await expect(wizard.getByText(writeContext)).toBeVisible();
    await expect(wizard.getByRole('tab', { name: /OTP/ })).toHaveCount(0);
    await expect(wizard).toContainText(`Toàn cửa hàng: ${shopName}`);
    await expect(wizard).not.toContainText(SHOP);
    await wizard.getByRole('radio', { name: 'GHTK', exact: true }).check();
    await expect(wizard.getByRole('radio', { name: /Cho phép thao tác/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(
      (
        await new AxeBuilder({ page })
          .include('[role=dialog]')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
          .analyze()
      ).violations.map((v) => v.id)
    ).toEqual([]);
    await page.screenshot({ path: info.outputPath('support-wizard-' + width + '.png') });
    await wizard.getByLabel('Tên gợi nhớ').fill('Kho A');
    await wizard.getByLabel('API token GHTK').fill('fixture-observe');
    await wizard.getByRole('button', { name: 'Kết nối', exact: true }).click();
    await expect(page.getByTestId('connect-result')).toContainText('GHTK đã xác nhận token');
    await page.getByRole('button', { name: /Đổi token/ }).click();
    await page.getByLabel('API token GHTK mới').fill('fixture-replacement');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /Đổi token/ })
      .click();
    await expect.poll(() => rotations).toBe(1);
    expect(
      await page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .some((entry) => entry.name.includes('/carrier-accounts/ghn-link/'))
      )
    ).toBe(false);
    grant = 'READ_ONLY';
    await page.getByRole('button', { name: 'Tải lại', exact: true }).click();
    await expect(
      page.getByText(`${supportContext} · Quyền hỗ trợ: Chỉ xem · hết hạn lúc 09:05`)
    ).toBeVisible();
    await expect(open).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Đổi token/ })).toHaveCount(0);
    await page.getByRole('button', { name: /Kiểm tra kết nối Kho A/ }).click();
    await expect(page.getByText('Kiểm tra kết nối thành công.')).toBeVisible();
    grant = 'READ_WRITE';
    await page.getByRole('button', { name: 'Tải lại', exact: true }).click();
    await open.click();
    await expect(wizard.getByText(writeContext)).toBeVisible();
    grant = 'expired';
    allow(page, 403);
    await page.clock.fastForward('01:06:00');
    await expect(wizard).toHaveCount(0);
    await expect(page.getByText(writeContext)).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText('quyền đã hết hạn');
    await expect(page.getByRole('button', { name: /Kiểm tra kết nối Kho A/ })).toHaveCount(0);
  });

test('a forbidden connect-result poll clears the support page and closes the wizard', async ({
  page,
}) => {
  let polls = 0;
  let withdrawn = false;
  await serve(
    page,
    (url, route) => {
      if (url.pathname.includes('/connect-result/')) {
        polls++;
        if (withdrawn) return failure(403, 'SUPPORT_ACCESS_REQUIRED');
        return {
          json: { data: { resource_id: account, command_id: command, status: 'PENDING' }, meta },
        };
      }
      if (route.request().method() === 'POST') {
        return {
          status: 202,
          json: { data: { resource_id: account, command_id: command, status: 'PENDING' }, meta },
        };
      }
      return {
        json: {
          data: [connectedAccount],
          meta: { ...meta, can_write: true, shop_name: shopName, grant_expires_at: expiresAt },
        },
      };
    },
    { at: path, match: /\/api\/(?:v1\/)?admin\/shops/, me: { role: 'PLATFORM_ADMIN' } }
  );
  const open = page.getByRole('button', { name: 'Kết nối tài khoản hãng' });
  const wizard = page.getByRole('dialog');
  await open.click();
  await wizard.getByRole('radio', { name: 'GHTK', exact: true }).check();
  await wizard.getByLabel('Tên gợi nhớ').fill('Kho B');
  await wizard.getByLabel('API token GHTK').fill('fixture-observe');
  await wizard.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByTestId('connect-result')).toContainText('Kho B');
  await expect.poll(() => polls).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: /Kiểm tra kết nối Kho A/ })).toBeVisible();
  await open.click();
  await expect(wizard).toBeVisible();

  allow(page, 403);
  problems.get(page)!.aborts = true;
  withdrawn = true;
  await page.clock.fastForward(3000);
  await expect(page.getByRole('alert')).toContainText('quyền đã hết hạn');
  await expect(page.getByTestId('connect-result')).toHaveCount(0);
  await expect(wizard).toHaveCount(0);
  await expect(open).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Kiểm tra kết nối Kho A/ })).toHaveCount(0);
});
