import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const MERCHANT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const API_MATCH = new RegExp(`/api/v1/admin/shops/${MERCHANT_ID}/tracking-reconciliation$`);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { TrackingReconciliationPanel } from './src/features/tracking-reconciliation/TrackingReconciliationPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/admin/tracking-reconciliation');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><TrackingReconciliationPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('runs body-free tracking reconciliation, displays run counts and outcomes, and passes axe', async ({
  page,
}) => {
  let receivedBody: string | null = 'UNSET';
  let receivedContentType: string | undefined;

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      expect(req.method()).toBe('POST');
      receivedBody = req.postData();
      receivedContentType = req.headers()['content-type'];
      return {
        status: 200,
        json: {
          data: {
            merchant_id: MERCHANT_ID,
            run_id: RUN_ID,
            expedited: 5,
            seeded: 2,
            claimed: 7,
            stored: 14,
            unmapped: 1,
            lost: 0,
            outcomes: { SUCCEEDED: 6, FINAL: 1 },
          },
          meta: { correlation_id: 'corr-trk02-run' },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã cửa hàng').fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Đối soát vận trình' })).toBeVisible();
  await expect(page.getByText(`Mã lượt chạy: …${RUN_ID.slice(-8)}`, { exact: true })).toBeVisible();
  await expect(page.getByText(RUN_ID)).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Mốc quét đã lưu: 14' })).toHaveAttribute(
    'data-tone',
    'ok'
  );
  await expect(page.getByRole('group', { name: 'Mất quyền xử lý: 0' })).toHaveAttribute(
    'data-tone',
    'neutral'
  );

  const table = page.getByRole('table', { name: 'Kết quả kiểm tra vận trình' });
  const successRow = table.getByRole('row').filter({ hasText: 'Thành công' });
  await expect(successRow.getByText('Thành công', { exact: true })).toHaveAttribute(
    'data-tone',
    'ok'
  );
  await expect(successRow.getByRole('cell').last()).toHaveText(/6$/);
  await expect(table.getByText(/SUCCEEDED|FINAL/)).toHaveCount(0);
  await expect(page.getByText('corr-trk02-run')).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('corr-trk02-run')).toBeVisible();
  expect(receivedBody).toBeNull();
  expect(receivedContentType).toBeUndefined();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel for non-platform-admin users without echoing raw server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  await page.getByLabel('Mã cửa hàng').fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();

  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toHaveAttribute('role', 'alert');
  await expect(
    forbidden.getByText(
      'Chỉ quản trị viên nền tảng mới có thể chạy đối soát thủ công cho cửa hàng.'
    )
  ).toBeVisible();
  await expect(forbidden.getByRole('link')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Chạy đối soát vận trình' })).toHaveCount(0);
  await expect(page.getByText(/PLATFORM_ADMIN/i)).toHaveCount(0);
  await expect(forbidden.getByText('corr-403')).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(forbidden.getByText('corr-403')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });
  await page.getByLabel('Mã cửa hàng').fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();

  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toBeVisible();
  await expect(signedOut.getByText('corr-401')).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(signedOut.getByText('corr-401')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('a rejected shop id marks and focuses the field without a request', async ({ page }) => {
  const sent: string[] = [];
  await serve(
    page,
    (_url, route) => {
      sent.push(route.request().method());
      return { status: 404, json: {} };
    },
    { match: /\/tracking-reconciliation/ }
  );

  const field = page.getByLabel('Mã cửa hàng');
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAttribute('aria-describedby', 'trk02-merchant-id-error');
  await expect(page.getByRole('alert')).toHaveText(
    'Mã cửa hàng không hợp lệ. Hãy sao chép đúng mã từ danh sách cửa hàng.'
  );
  await expect(field).toBeFocused();
  await field.fill('not-a-uuid');
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  expect(sent).toEqual([]);
});

for (const [status, code, title] of [
  [404, 'SHOP_NOT_FOUND', 'Không tìm thấy cửa hàng'],
  [409, 'TRACKING_POLL_UNAVAILABLE', 'Chưa thể kiểm tra vận trình từ hãng'],
] as const) {
  test(`shows a localized ${status} state without losing the entered shop`, async ({ page }) => {
    allow(page, status);
    await serve(page, () => failure(status, code), { match: API_MATCH });
    const field = page.getByLabel('Mã cửa hàng');
    await field.fill(MERCHANT_ID);
    await field.press('Enter');
    await expect(page.getByRole('alert').getByRole('heading', { name: title })).toBeVisible();
    await expect(field).toHaveValue(MERCHANT_ID);
    await expect(page.getByText(code)).toHaveCount(0);
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(page.getByText(`corr-${status}`)).toBeHidden();
  });
}

test('retries a server failure and shows a successful run without outcomes', async ({ page }) => {
  let attempts = 0;
  allow(page, 503);
  await serve(
    page,
    () => {
      if (++attempts === 1) return failure(503, 'SERVICE_UNAVAILABLE');
      return {
        json: {
          data: {
            merchant_id: MERCHANT_ID,
            run_id: RUN_ID,
            expedited: 0,
            seeded: 0,
            claimed: 0,
            stored: 0,
            unmapped: 0,
            lost: 0,
            outcomes: { SKIPPED: 0 },
          },
          meta: { correlation_id: 'corr-empty-run' },
        },
      };
    },
    { match: API_MATCH }
  );
  await page.getByLabel('Mã cửa hàng').fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();
  const error = page.getByTestId('state-error');
  await expect(error.getByRole('alert').getByRole('heading')).toHaveText(
    'Không thể chạy đối soát vận trình'
  );
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(
    page.getByRole('heading', { name: 'Không có vận đơn nào được kiểm tra trong lượt chạy này.' })
  ).toBeVisible();
  await expect(page.getByRole('table', { name: 'Kết quả kiểm tra vận trình' })).toHaveCount(0);
  expect(attempts).toBe(2);
});
