import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  SECRET,
  allow,
  failure,
  isList,
  list,
  openTechnicalReference,
  policy,
  problems,
  registerSettlementHarness,
  serve,
} from './settlement-policies-harness';

registerSettlementHarness();

test('AC-SET-01-16: versions grouped by carrier account with values, range and detail', async ({
  page,
}) => {
  const rejected = policy(3, {
    carrier_account_id: ACCOUNT_B,
    version: 1,
    status: 'REJECTED',
    submitted_by: '22222222-2222-4222-8222-222222222222',
    submitted_at: '2026-12-02T04:00:00Z',
    reviewed_by: '33333333-3333-4333-8333-333333333333',
    reviewed_at: '2026-12-02T05:00:00Z',
    review_note: 'Sai phụ lục',
  });
  const seen = await serve(page, () =>
    list([policy(2, { effective_to: '2027-06-30', holidays: [] }), policy(1), rejected])
  );
  const groupA = page.getByTestId(`account-${ACCOUNT_A}`);
  await expect(groupA).toContainText('Chưa có tên · …aaaaaa');
  await expect(groupA).not.toContainText(ACCOUNT_A);
  await expect(page.getByRole('heading', { level: 1, name: 'Chính sách đối soát' })).toHaveCount(1);
  const row = page.getByTestId(`policy-row-${policy(2).id}`);
  await expect(row).toContainText('v2');
  await expect(row).toContainText('Bản nháp');
  await expect(row).toContainText('2 ngày sau giao');
  await expect(row).toContainText('T2, T4, T6 lúc 17:00');
  await expect(row).toContainText('1 ngày làm việc');
  await expect(row).toContainText('01/12/2026 – 30/06/2027');
  await expect(groupA.getByTestId(`policy-row-${policy(1).id}`)).toContainText('không thời hạn');
  await expect(page.getByTestId(`account-${ACCOUNT_B}`)).toContainText('Bị từ chối');
  expect(seen[0].searchParams.get('page')).toBe('1');
  expect(seen[0].searchParams.get('page_size')).toBe('50');
  expect(seen[0].searchParams.has('carrier_account_id')).toBe(false);
  // A viewer without author or approve grants sees no review action.
  await expect(page.getByRole('button', { name: /Gửi duyệt|Duyệt|Từ chối/ })).toHaveCount(0);

  const detail = page.getByTestId(`policy-detail-${policy(1).id}`);
  await expect(detail).toBeHidden();
  await groupA
    .getByTestId(`policy-row-${policy(1).id}`)
    .getByRole('button', { name: /Xem chi tiết/ })
    .click();
  await expect(detail).toContainText('Hợp đồng GHN 2026, Phụ lục 4, điều 2.1');
  await expect(detail).toContainText('25/12/2026');
  await expect(detail).toContainText('Người dùng · …111111');
  await expect(detail).not.toContainText(policy(1).created_by);
  await expect(detail).toContainText('Bản nháp không dùng để dự tính');

  const rejectedRow = page.getByTestId(`policy-row-${rejected.id}`);
  await rejectedRow.getByRole('button', { name: /Xem chi tiết/ }).click();
  const rejectedDetail = page.getByTestId(`policy-detail-${rejected.id}`);
  await expect(rejectedDetail).toContainText('Sai phụ lục');
  await expect(rejectedDetail).toContainText('Người dùng · …333333');
  await expect(rejectedDetail).not.toContainText('33333333-3333-4333-8333-333333333333');
  await expect(page.getByRole('link', { name: 'Chính sách đối soát' })).toHaveAttribute(
    'aria-current',
    'page'
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-SET-01-16: paging moves by page and recovers from an empty page', async ({ page }) => {
  const full = Array.from({ length: 50 }, (_, i) => policy(i + 1));
  const seen = await serve(page, (url) => {
    const n = Number(url.searchParams.get('page'));
    return n === 1 ? list(full) : n === 2 ? list([policy(99)], 2) : list([], 3);
  });
  const previous = page.getByRole('button', { name: 'Trang trước' });
  const next = page.getByRole('button', { name: 'Trang sau' });
  await expect(page.getByTestId(`policy-row-${policy(50).id}`)).toBeVisible();
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(page.getByTestId(`policy-row-${policy(99).id}`)).toBeVisible();
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(page.getByTestId(`policy-row-${policy(50).id}`)).toBeVisible();
  expect(seen.map((u) => u.searchParams.get('page'))).toEqual(['1', '2', '1']);

  await page.unroute(isList);
  await page.route(isList, (route) => route.fulfill(list([], 2)));
  await next.click();
  await expect(page.getByTestId('state-empty')).toContainText('Trang này không còn');
  await page.unroute(isList);
  await page.route(isList, (route) => route.fulfill(list([])));
  await page.getByRole('button', { name: 'Về trang trước' }).click();
  await expect(page.getByTestId('state-empty')).toContainText('Chưa có phiên bản');
  await expect(page.getByText('Trang 1', { exact: true })).toBeVisible();
});

test('AC-SET-01-17: 403 shows the forbidden state without server text', async ({ page }) => {
  allow(page, 403);
  // The permission check may still be in flight when the list unmounts.
  problems.get(page)!.aborts = true;
  await serve(page, () => failure(403, 'FORBIDDEN'));
  const panel = page.getByTestId('state-forbidden');
  await expect(panel).toContainText('chưa được cấp quyền');
  await openTechnicalReference(panel, 'corr-403');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-SET-01-17: 401 signs out and keeps the correlation id', async ({ page }) => {
  allow(page, 401);
  // The permission check may still be in flight when the list unmounts.
  problems.get(page)!.aborts = true;
  await serve(page, () => failure(401, 'SESSION_INVALID'));
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toContainText('Bạn cần đăng nhập lại');
  await openTechnicalReference(signedOut, 'corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-SET-01-17: a 5xx and a malformed body show an error with retry', async ({ page }) => {
  allow(page, 503);
  let call = 0;
  await serve(page, () => {
    call += 1;
    if (call === 1) return failure(503, 'SERVICE_UNAVAILABLE');
    if (call === 2) return list([{ ...policy(1), merchant_id: 'm2' } as never]);
    return list([policy(1)]);
  });
  const error = page.getByTestId('state-error');
  await openTechnicalReference(error, 'corr-503');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await openTechnicalReference(error, 'corr-list');
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toHaveCount(0);
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toBeVisible();
});

test('AC-SET-01-17: another tab signing in keeps the newer session and shows replaced', async ({
  page,
}) => {
  // A replaced answer is decided at its status line and its body read is cancelled.
  problems.get(page)!.aborts = true;
  await serve(page, async () => {
    await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
    return list([policy(1)]);
  });
  await expect(page.getByTestId('state-session-replaced')).toBeVisible();
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
});
