import { test, expect } from '@playwright/test';
import {
  allow,
  failure,
  LEDGER_SESSION_ID,
  registerLedgerHarness,
  serve,
} from './cod-ledger-harness';

const path = '/api/v1/admin/finance/usage-preview';
registerLedgerHarness(`import React from 'react'; import {createRoot} from 'react-dom/client';
import Page from './src/app/admin/finance/page'; import {AuthProvider} from './src/context/AuthContext';
import {AppShell} from './src/components/shell/AppShell';
window.mountLedger = (shell) => {
history.replaceState(null,'','/admin/finance'+location.search);
createRoot(document.getElementById('root')).render(<AuthProvider>{shell ? <AppShell defaultOpen><Page/></AppShell> : <Page/>}</AuthProvider>);
};`);

const absent = { value: null, reason: 'SOURCE_ABSENT' };
function report(period: string, coverage: string) {
  const empty = coverage === 'EMPTY',
    unpriced = coverage === 'UNPRICED',
    full = coverage === 'COMPLETE';
  const [year, month] = period.split('-').map(Number);
  return {
    json: {
      meta: { correlation_id: '11111111-2222-4333-8444-555555555555' },
      data: {
        period,
        timezone: 'Asia/Ho_Chi_Minh',
        scope: 'AUTHORIZED_AGGREGATE',
        start_inclusive: new Date(Date.UTC(year, month - 1, 1, -7)).toISOString(),
        end_exclusive: new Date(Date.UTC(year, month, 1, -7)).toISOString(),
        observed_at: '2026-12-08T06:00:00Z',
        charges: empty ? 0 : 3,
        waivers: 0,
        reinstatements: 0,
        net_units: empty ? 0 : 3,
        total_lines: empty ? 0 : 3,
        priced_lines: empty || unpriced ? 0 : full ? 3 : 2,
        unpriced_lines: empty || full ? 0 : unpriced ? 3 : 1,
        coverage,
        audit_capture_coverage: 'UNKNOWN',
        gross_charge_vnd: empty ? 0 : full ? 4500 : null,
        waiver_vnd: 0,
        reinstatement_vnd: 0,
        net_usage_vnd: empty ? 0 : full ? 4500 : null,
        gross_recognized_revenue_vnd: absent,
        recognized_adjustments_vnd: absent,
        net_recognized_revenue_vnd: absent,
        direct_cost_vnd: absent,
        gross_profit_vnd: { value: null, reason: 'INPUTS_UNAVAILABLE' },
      },
    },
  };
}

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'fixture', role: 'PLATFORM_ADMIN' }));
    localStorage.setItem('shipde_merchant', 'null');
  });
});

test('AC6 month, aggregate navigation, coverage, failed switch, retry and session end', async ({
  page,
}) => {
  allow(page, 403, 503, 401);
  let status = 200;
  const seen = await serve(
    page,
    (url) => {
      expect(Array.from(url.searchParams.keys())).toEqual(['period']);
      const period = url.searchParams.get('period')!;
      return status === 200
        ? report(
            period,
            { '2101-01': 'PARTIAL', '2101-02': 'UNPRICED', '2101-03': 'EMPTY' }[period] ??
              'COMPLETE'
          )
        : failure(status, status === 401 ? 'SESSION_INVALID' : 'FORBIDDEN');
    },
    { list: path }
  );
  const input = page.getByLabel('Tháng', { exact: true });
  await expect(page.getByText('4.500', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Asia/Ho_Chi_Minh')).toBeVisible();
  await expect(page.getByText('Chưa có nguồn hạch toán').first()).toBeVisible();
  await expect(page.getByText('Chưa xác định độ bao phủ kiểm toán')).toBeVisible();
  const original = await input.inputValue();
  await expect(page).toHaveURL(new RegExp('period=' + original));
  await expect(page).toHaveURL(/scope=active/);
  const tile = page.getByRole('button', { name: /Miễn phí/ });
  await tile.click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('tbody')).toContainText('Miễn phí');
  await tile.click();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await input.fill('2101-01');
  await expect(page.getByText('Thiếu một phần')).toBeVisible();
  await expect(page.getByText('4.500', { exact: false })).toHaveCount(0);
  await input.fill('2101-02');
  await expect(page.getByText('Chưa có giá')).toBeVisible();
  await page.goBack();
  await expect(input).toHaveValue('2101-01');
  await expect(page.getByText('Thiếu một phần')).toBeVisible();
  await input.fill('2101-03');
  await expect(page.getByText('Chưa có dòng sử dụng trong kỳ')).toBeVisible();
  await page.getByRole('button', { name: 'Xem tháng trước' }).click();
  await expect(input).toHaveValue('2101-02');
  await expect(page.getByText('Chưa có giá')).toBeVisible();
  status = 503;
  await input.fill('2101-04');
  await expect(page.getByRole('alert')).toContainText('Chưa tải được');
  await expect(page.getByText('Phí sử dụng theo bảng giá')).toHaveCount(0);
  status = 200;
  await page.getByRole('button', { name: 'Tải lại kỳ' }).click();
  await expect(page.getByText('4.500', { exact: false }).first()).toBeVisible();
  status = 403;
  await page.getByRole('button', { name: 'Làm mới kỳ' }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa có quyền');
  status = 401;
  await page.getByRole('button', { name: 'Kiểm tra quyền' }).click();
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toBeNull();
  expect(seen.every((url) => url.pathname === path)).toBe(true);
});

test('AC6 the shopless admin shell exposes finance without a tenant roles request', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) => {
      if (url.pathname === '/api/v1/me')
        return { json: { data: { role: 'PLATFORM_ADMIN', merchant_id: null, status: 'active' } } };
      return report(url.searchParams.get('period')!, 'COMPLETE');
    },
    { at: 'shell', match: /\/api\/v1\/(?:me$|roles$|admin\/finance\/usage-preview\?)/ }
  );
  await expect(
    page
      .getByRole('navigation', { name: 'Điều hướng chính' })
      .getByRole('link', { name: 'Tài chính' })
  ).toHaveAttribute('href', '/admin/finance');
  await expect(page.getByText('Đủ đơn giá')).toBeVisible();
  expect(seen.map((url) => url.pathname)).toEqual(['/api/v1/me', path]);
});

test('AC6 reload preserves month and scope, clearing returns to the current month', async ({
  page,
}) => {
  const read = (url: URL) => report(url.searchParams.get('period')!, 'COMPLETE');
  await serve(page, read, { list: path });
  const input = page.getByLabel('Tháng', { exact: true });
  await expect(page.getByText('Đủ đơn giá')).toBeVisible();
  const current = await input.inputValue();
  await input.fill('2101-06');
  await expect(page.getByText('Đủ đơn giá')).toBeVisible();
  await page.route('**/admin/finance?*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><div id="root"></div></html>',
    })
  );
  await page.reload();
  const after = await serve(page, read, { list: path });
  await expect(page.getByText('Đủ đơn giá')).toBeVisible();
  expect(after[0].search).toBe('?period=2101-06');
  await expect(input).toHaveValue('2101-06');
  await input.fill('');
  await expect(input).toHaveValue(current);
  await expect(page).toHaveURL(/scope=active/);
});

test('AC6 pending and invalid responses clear amounts and stale cross-tab sessions', async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  let calls = 0;
  await serve(
    page,
    async (url) => {
      const reply = report(url.searchParams.get('period')!, 'COMPLETE');
      if (++calls === 2) {
        await held;
        reply.json.data.net_usage_vnd = 1;
      }
      return reply;
    },
    { list: path }
  );
  await expect(page.getByText('Đủ đơn giá')).toBeVisible();
  await page.getByRole('button', { name: 'Làm mới kỳ' }).click();
  await expect(page.getByRole('status')).toHaveText('Đang tải kỳ');
  await expect(page.getByText('4.500', { exact: false })).toHaveCount(0);
  release();
  await expect(page.getByRole('alert')).toBeFocused();
  await page.getByRole('button', { name: 'Tải lại kỳ' }).click();
  await expect(page.getByText('Đủ đơn giá')).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem(
      'shipde_session_ref',
      'cookie-session.22222222-2222-4222-8222-222222222222.4102444800'
    );
    window.dispatchEvent(new Event('storage'));
  });
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toBeVisible();
  await expect(page.getByText('4.500', { exact: false })).toHaveCount(0);
});

test('records an external refund only with evidence and reason, then refreshes the queue', async ({
  page,
}) => {
  allow(page, 503);
  const payloads: unknown[] = [];
  const row = { sepay_id: '1234', amount_vnd: 107999, code: 'SDABCDEFGH', refund_eligible: true };
  await page.route('**/api/v1/admin/billing/unmatched?page=1', (route) => {
    expect(route.request().headers().authorization).toBeUndefined();
    expect(route.request().headers()['x-shipde-session']).toBe(LEDGER_SESSION_ID);
    return route.fulfill({ json: { data: payloads.length < 2 ? [row] : [] } });
  });
  await page.route('**/api/v1/admin/billing/transactions/1234/refund-outside-system', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers().authorization).toBeUndefined();
    expect(route.request().headers()['x-shipde-session']).toBe(LEDGER_SESSION_ID);
    payloads.push(route.request().postDataJSON());
    return route.fulfill(
      payloads.length === 1
        ? failure(503, 'SERVICE_UNAVAILABLE')
        : { json: { data: { refunded: true } } }
    );
  });
  await serve(page, (url) => report(url.searchParams.get('period')!, 'COMPLETE'), { list: path });
  await page.getByRole('button', { name: 'Đối soát giao dịch gia hạn' }).click();
  await page.getByRole('button', { name: 'Ghi nhận hoàn tiền' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ghi nhận đã hoàn tiền ngoài hệ thống' });
  const confirm = dialog.getByRole('button', { name: 'Xác nhận đã hoàn tiền' });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Mã tham chiếu chứng từ hoàn tiền').fill('  BANK-REF-1  ');
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Lý do ghi nhận').fill('Hoàn khoản sai số tiền');
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Đã ghi nhận khoản hoàn tiền ngoài hệ thống.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ghi nhận hoàn tiền' })).toHaveCount(0);
  const expected = { evidence_reference: 'BANK-REF-1', reason: 'Hoàn khoản sai số tiền' };
  expect(payloads).toEqual([expected, expected]);
});
