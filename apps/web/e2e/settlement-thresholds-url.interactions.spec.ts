import { expect, test } from '@playwright/test';
import { allow, failure, SECRET, serve } from './cod-ledger-harness';
import {
  ACCOUNT_ID,
  API_MATCH,
  APPROVER_ID,
  AUTHOR_ID,
  DRAFT_ID,
  registerThresholdHarness,
} from './settlement-thresholds-harness';

test.describe.configure({ mode: 'serial' });
registerThresholdHarness();

const LIST_PATH = '/api/v1/policies/settlement-thresholds';
const threshold = {
  id: DRAFT_ID,
  carrier_account_id: ACCOUNT_ID,
  version: 1,
  status: 'APPROVED',
  minimum_remittance_vnd: 500000,
  source_reference: 'HĐ GHN 2026 Điều 4.1',
  effective_from: '2026-12-06',
  created_by: AUTHOR_ID,
  created_at: '2026-12-05T10:00:00.000Z',
  approved_by: APPROVER_ID,
  approved_at: '2026-12-05T12:00:00.000Z',
};
const listReply = (items: unknown[]) => ({
  status: 200,
  json: { data: items, meta: { correlation_id: 'corr-list', page: 1, page_size: 50 } },
});

test('the version filter is kept in the URL and restored by Back and Forward', async ({ page }) => {
  const seen = await serve(
    page,
    (url) => listReply(url.searchParams.has('carrier_account_id') ? [threshold] : []),
    { match: API_MATCH }
  );
  const filter = page.getByLabel('Lọc theo tài khoản hãng');
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xóa bộ lọc' })).toHaveCount(0);
  await filter.selectOption(ACCOUNT_ID);
  await expect(page).toHaveURL(/\/reconciliation\/settlement-thresholds$/);
  await page.getByRole('button', { name: 'Lọc phiên bản' }).click();
  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?carrier_account_id=${ACCOUNT_ID}$`));
  await page.goBack();
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await expect(filter).toHaveValue('');
  await page.goForward();
  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  await expect(filter).toHaveValue(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await expect(page).toHaveURL(/\/reconciliation\/settlement-thresholds$/);
  expect(
    seen
      .filter((url) => url.pathname === LIST_PATH)
      .map((url) => url.searchParams.get('carrier_account_id'))
  ).toEqual([null, ACCOUNT_ID, null, ACCOUNT_ID, null]);
});

test('a URL opens the effective lookup and drops an invalid filter, keeping other parameters', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) =>
      url.pathname.endsWith('/effective')
        ? { status: 200, json: { data: threshold, meta: { correlation_id: 'corr-eff' } } }
        : listReply([threshold]),
    {
      match: API_MATCH,
      at: `/reconciliation/settlement-thresholds?merchant_id=other-shop&carrier_account_id=not-a-uuid&effective_account_id=${ACCOUNT_ID}&effective_on=2026-12-10`,
    }
  );
  await expect(page.getByText(/Đang áp dụng v1/)).toBeVisible();
  await expect(page.getByLabel('Tài khoản tra cứu')).toHaveValue(ACCOUNT_ID);
  await expect(page.getByLabel('Ngày áp dụng')).toHaveValue('2026-12-10');
  await expect(page.getByLabel('Lọc theo tài khoản hãng')).toHaveValue('');
  const effective = seen.filter((url) => url.pathname.endsWith('/effective'));
  expect(effective.map((url) => url.search)).toEqual([
    `?carrier_account_id=${ACCOUNT_ID}&on=2026-12-10`,
  ]);
  expect(
    seen
      .filter((url) => url.pathname === LIST_PATH)
      .map((url) => url.searchParams.has('carrier_account_id'))
  ).toEqual([false]);

  await page.getByLabel('Ngày áp dụng').fill('2026-12-20');
  await page.getByRole('button', { name: 'Tra cứu ngưỡng' }).click();
  await expect(page).toHaveURL(/merchant_id=other-shop.*effective_on=2026-12-20$/);
  await page.goBack();
  await expect(page.getByLabel('Ngày áp dụng')).toHaveValue('2026-12-10');
});

test('a version filter answered only after a retry is still written to the URL', async ({
  page,
}) => {
  allow(page, 503);
  let filtered = 0;
  await serve(
    page,
    (url) => {
      if (!url.searchParams.has('carrier_account_id')) return listReply([]);
      filtered += 1;
      return filtered === 1 ? failure(503, 'SERVICE_UNAVAILABLE') : listReply([threshold]);
    },
    { match: API_MATCH }
  );
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await page.getByLabel('Lọc theo tài khoản hãng').selectOption(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Lọc phiên bản' }).click();
  await page.getByRole('button', { name: /Thử lại/ }).click();
  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?carrier_account_id=${ACCOUNT_ID}$`));
});

test('shows the forbidden list state with safe navigation and a collapsed reference', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden.getByRole('status')).toContainText(
    'Vai trò của bạn chưa được cấp quyền xem chính sách ngưỡng chuyển khoản.'
  );
  await expect(forbidden.getByRole('link', { name: 'Về phiên bản bảng giá' })).toHaveAttribute(
    'href',
    '/reconciliation/rates/versions'
  );
  await expect(forbidden.getByRole('link', { name: 'Về trang tổng quan' })).toHaveAttribute(
    'href',
    '/dashboard'
  );
  const support = page.getByText('corr-403', { exact: true });
  await expect(support).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
