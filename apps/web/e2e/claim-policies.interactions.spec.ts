import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  ORIGIN,
  LIST,
  allow,
  failure,
  list,
  policy,
  problems,
  serve,
  registerClaimsHarness,
} from './claim-policies-harness';

registerClaimsHarness();

test('lists versions with source, author, reviewer, status and range; detail toggles', async ({
  page,
}) => {
  const seen = await serve(page, () =>
    list([policy(2, { effective_to: '2027-06-30' }), policy(1)])
  );
  const row = page.getByTestId(`policy-row-${policy(2).id}`);
  await expect(row).toContainText('GHN');
  await expect(row).toContainText('Hư hỏng');
  await expect(row).toContainText('v2');
  await expect(row).toContainText('Bản nháp');
  await expect(row).toContainText('7 ngày sau khi giao thành công');
  await expect(row).toContainText('01/12/2026 – 30/06/2027');
  await expect(row.getByRole('link', { name: /Mở xét duyệt.*v2/ })).toHaveAttribute(
    'href',
    `/reconciliation/rates/claims/${policy(2).id}/review`
  );
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toContainText('không thời hạn');
  expect(seen[0].searchParams.get('page')).toBe('1');
  expect(seen[0].searchParams.get('page_size')).toBe('50');
  expect(seen[0].searchParams.has('carrier_code')).toBe(false);

  const detail = page.getByTestId(`policy-detail-${policy(2).id}`);
  await expect(detail).toBeHidden();
  const toggle = row.getByRole('button', { name: /chi tiết/ });
  await expect(toggle).toHaveAccessibleName(/^Xem chi tiết/);
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(detail).toContainText('Hợp đồng GHN 2026, Phụ lục 3, điều 5.2');
  await expect(detail).toContainText('Video đóng gói');
  await expect(detail).toContainText('Bằng chứng giao hàng');
  await expect(detail).toContainText(policy(2).created_by);
  await expect(detail.getByText(policy(2).created_by, { exact: true })).toBeHidden();
  const actor49 = detail.getByText(policy(2).created_by, { exact: true });
  await actor49.locator('xpath=ancestor::details/summary').click();
  await expect(actor49).toBeVisible();
  await expect(detail).toContainText('Chưa có. Bản nháp chưa được duyệt');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await row.getByRole('button', { name: /Ẩn chi tiết/ }).click();
  await expect(detail).toBeHidden();
});

test('A2 review statuses show their label, submitter, reviewer and reject reason', async ({
  page,
}) => {
  const submitted = {
    submitted_by: '22222222-2222-4222-8222-222222222222',
    submitted_at: '2026-12-02T04:00:00Z',
  };
  const reviewed = {
    ...submitted,
    reviewed_by: '33333333-3333-4333-8333-333333333333',
    reviewed_at: '2026-12-02T05:00:00Z',
  };
  const rejected = policy(4, { ...reviewed, status: 'REJECTED', review_note: 'Sai phụ lục' });
  await serve(page, () =>
    list([
      policy(3, { ...reviewed, status: 'APPROVED' }),
      rejected,
      policy(2, { ...submitted, status: 'PENDING_REVIEW' }),
    ])
  );
  await expect(page.getByTestId(`policy-row-${policy(3).id}`)).toContainText('Đã duyệt');
  await expect(page.getByTestId(`policy-row-${policy(2).id}`)).toContainText('Chờ duyệt');
  const row = page.getByTestId(`policy-row-${rejected.id}`);
  await expect(row).toContainText('Bị từ chối');
  await row.getByRole('button', { name: /chi tiết/ }).click();
  const detail = page.getByTestId(`policy-detail-${rejected.id}`);
  await expect(detail).toContainText(submitted.submitted_by);
  await expect(detail).toContainText(reviewed.reviewed_by);
  await expect(detail.getByText(reviewed.reviewed_by!, { exact: true })).toBeHidden();
  const actor83 = detail.getByText(reviewed.reviewed_by!, { exact: true });
  await actor83.locator('xpath=ancestor::details/summary').click();
  await expect(actor83).toBeVisible();
  await expect(detail).toContainText('Lý do từ chối');
  await expect(detail).toContainText('Sai phụ lục');
  await expect(row.getByRole('link', { name: /Xem kết quả duyệt.*v4/ })).toHaveAttribute(
    'href',
    `/reconciliation/rates/claims/${rejected.id}/review`
  );
  await expect(page.getByRole('button', { name: /Duyệt|Từ chối|Gửi duyệt/ })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('filters send carrier and category; filtered empty state clears filters', async ({ page }) => {
  const seen = await serve(page, (url) =>
    url.searchParams.get('claim_category') === 'LOST' ? list([]) : list([policy(1)])
  );
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('VIETTEL_POST');
  await expect.poll(() => seen.at(-1)?.searchParams.get('carrier_code')).toBe('VIETTEL_POST');
  // The table renders only once the answer body is read; changing a filter before that aborts the
  // in-flight request (D3), which the harness counts as a failed request.
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await page.getByLabel('Loại khiếu nại').selectOption('LOST');
  await expect(page.getByTestId('state-empty')).toContainText('Không có phiên bản nào khớp');
  expect(seen.at(-1)?.searchParams.get('claim_category')).toBe('LOST');
  expect(seen.at(-1)?.searchParams.get('carrier_code')).toBe('VIETTEL_POST');
  await page.getByTestId('state-empty').getByRole('button', { name: 'Xoá bộ lọc' }).click();
  await expect(page.getByTestId('policy-table')).toBeVisible();
  expect(seen.at(-1)?.searchParams.has('carrier_code')).toBe(false);
  expect(seen.at(-1)?.searchParams.has('claim_category')).toBe(false);
  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  await expect.poll(() => seen.at(-1)?.searchParams.get('carrier_code')).toBe('GHN');
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click();
  await expect.poll(() => seen.at(-1)?.searchParams.has('carrier_code')).toBe(false);
});

test('filters are kept in the URL and restored by Back and Forward', async ({ page }) => {
  const seen = await serve(page, () => list([policy(1)]));
  const table = page.getByTestId('policy-table');
  const carrier = page.getByLabel('Hãng vận chuyển');
  const category = page.getByLabel('Loại khiếu nại');
  await expect(table).toBeVisible();
  await carrier.selectOption('GHN');
  await expect(page).toHaveURL(/\?carrier_code=GHN$/);
  await expect(table).toBeVisible();
  await category.selectOption('DAMAGED');
  await expect(page).toHaveURL(/\?carrier_code=GHN&claim_category=DAMAGED$/);
  await expect(table).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\?carrier_code=GHN$/);
  await expect(category).toHaveValue('');
  await expect(carrier).toHaveValue('GHN');
  await expect(table).toBeVisible();
  await page.goForward();
  await expect(category).toHaveValue('DAMAGED');
  await expect(table).toBeVisible();
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click();
  await expect(page).toHaveURL(new RegExp(`${ORIGIN}/$`));
  await expect(carrier).toHaveValue('');
  expect(
    seen.map((url) => [
      url.searchParams.get('carrier_code'),
      url.searchParams.get('claim_category'),
    ])
  ).toEqual([
    [null, null],
    ['GHN', null],
    ['GHN', 'DAMAGED'],
    ['GHN', null],
    ['GHN', 'DAMAGED'],
    [null, null],
  ]);
  for (const url of seen) expect(url.searchParams.get('page')).toBe('1');
});

test('a filtered URL opens filtered, ignoring unknown values and keeping other parameters', async ({
  page,
}) => {
  const seen = await serve(
    page,
    () => list([policy(1)]),
    '/reconciliation/rates/claims?merchant_id=other-shop&carrier_code=VTP&claim_category=LOST'
  );
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await expect(page.getByLabel('Hãng vận chuyển')).toHaveValue('');
  await expect(page.getByLabel('Loại khiếu nại')).toHaveValue('LOST');
  expect(seen.map((url) => url.searchParams.get('claim_category'))).toEqual(['LOST']);
  expect(seen[0].searchParams.has('carrier_code')).toBe(false);
  expect(seen[0].searchParams.has('merchant_id')).toBe(false);
  await page.getByLabel('Hãng vận chuyển').selectOption('JT');
  // Param order is not part of the contract: check the path and each param on its own.
  await expect
    .poll(() => {
      const url = new URL(page.url());
      return [
        url.pathname,
        url.searchParams.get('merchant_id'),
        url.searchParams.get('claim_category'),
        url.searchParams.get('carrier_code'),
      ];
    })
    .toEqual(['/reconciliation/rates/claims', 'other-shop', 'LOST', 'JT']);
  expect(seen.every((url) => !url.searchParams.has('merchant_id'))).toBe(true);
});

test('a filter answered only after a retry is still written to the URL', async ({ page }) => {
  allow(page, 503);
  let ghn = 0;
  await serve(page, (url) => {
    if (url.searchParams.get('carrier_code') !== 'GHN') return list([policy(1)]);
    ghn += 1;
    return ghn === 1 ? failure(503, 'SERVICE_UNAVAILABLE') : list([policy(1)]);
  });
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  const panel = page.getByTestId('state-error');
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${ORIGIN}/$`));
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await expect(page).toHaveURL(/\?carrier_code=GHN$/);
});

test('paging moves by page and recovers from an empty page', async ({ page }) => {
  const full = Array.from({ length: 50 }, (_, i) => policy(i + 1));
  const seen = await serve(page, (url) => {
    const n = Number(url.searchParams.get('page'));
    return n === 1 ? list(full) : n === 2 ? list([policy(99)], 2) : list([], 3);
  });
  const previous = page.getByRole('button', { name: 'Trang trước' });
  const next = page.getByRole('button', { name: 'Trang sau' });
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(page.getByText('Trang 2', { exact: true })).toBeVisible();
  await expect(page.getByTestId(`policy-row-${policy(99).id}`)).toBeVisible();
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(page.getByTestId(`policy-row-${policy(50).id}`)).toBeVisible();
  expect(seen.map((u) => u.searchParams.get('page'))).toEqual(['1', '2', '1']);

  await page.unroute(`${ORIGIN}${LIST}*`);
  await page.route(`${ORIGIN}${LIST}*`, (route) => route.fulfill(list([], 2)));
  await next.click();
  await expect(page.getByTestId('state-empty')).toContainText('Trang này không còn');
  await page.unroute(`${ORIGIN}${LIST}*`);
  await page.route(`${ORIGIN}${LIST}*`, (route) => route.fulfill(list([policy(1)])));
  await page.getByRole('button', { name: 'Về trang trước' }).click();
  await expect(page.getByText('Trang 1', { exact: true })).toBeVisible();
});

test('a late answer for an old filter never replaces the newest one', async ({ page }) => {
  problems.get(page)!.aborts = true;
  let releaseOld: () => void = () => {};
  const oldHeld = new Promise<void>((done) => (releaseOld = done));
  await serve(page, async (url) => {
    const carrier = url.searchParams.get('carrier_code');
    if (carrier === 'GHN') {
      await oldHeld;
      return list([policy(7, { carrier_code: 'GHN', source_reference: 'CŨ' })]);
    }
    return list([policy(8, { carrier_code: 'GHTK' })]);
  });
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  await expect(page.getByRole('status')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Trang sau' })).toBeDisabled();
  await page.getByLabel('Hãng vận chuyển').selectOption('GHTK');
  await expect(page.getByTestId(`policy-row-${policy(8).id}`)).toBeVisible();
  releaseOld();
  await page.waitForTimeout(300);
  await expect(page.getByTestId(`policy-row-${policy(7).id}`)).toHaveCount(0);
  await expect(page.getByTestId(`policy-row-${policy(8).id}`)).toBeVisible();
});
