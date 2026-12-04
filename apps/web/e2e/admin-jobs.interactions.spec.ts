import { test, expect } from '@playwright/test';
import { CORR, allow, counts, event, list, registerJobsHarness, serve } from './admin-jobs-harness';

registerJobsHarness();

test('AC-ADM-02-08: dead letters with counts, local times and withheld fields; switch status', async ({
  page,
}) => {
  const failed = [
    event(1),
    event(2, { event_type: null, correlation_id: null, has_error: false, attempts: 3 }),
  ];
  const pending = [event(3, { status: 'PENDING', attempts: 0, has_error: false })];
  const c = counts(2, 1, 0);
  const seen = await serve(page, (url) => {
    const status = url.searchParams.get('status');
    if (status === 'PENDING') return list(pending, c, 'PENDING');
    if (status === 'PROCESSING') return list([], c, 'PROCESSING');
    return list(failed, c);
  });

  const table = page.getByTestId('outbox-table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  expect(seen[0].searchParams.toString()).toBe('status=FAILED&page=1&page_size=50');
  await expect(page.getByTestId('status-FAILED')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('count-FAILED')).toHaveText('2');
  await expect(page.getByTestId('count-PENDING')).toHaveText('1');
  await expect(page.getByTestId('count-PROCESSING')).toHaveText('0');

  const first = page.getByTestId(`outbox-row-${failed[0].id}`);
  await expect(first).toContainText('shipment.created');
  await expect(first).toContainText('Có lỗi (ẩn nội dung)');
  // 03:05Z is 10:05 business time (Asia/Ho_Chi_Minh).
  await expect(first.locator('time').first()).toContainText('10:05:00');
  await expect(first).toContainText('11111111-2222-4333-8444-555555555555');
  const second = page.getByTestId(`outbox-row-${failed[1].id}`);
  await expect(second).toContainText('Không hiển thị được');
  await expect(second).toContainText('Không có mã hợp lệ');
  await expect(second).toContainText('Không ghi nhận');
  await expect(page.getByText(`Mã tra cứu: ${CORR}`)).toBeVisible();

  await page.getByTestId('status-PENDING').click();
  await expect(page.getByTestId(`outbox-row-${pending[0].id}`)).toBeVisible();
  await expect(page.getByTestId('status-PENDING')).toHaveAttribute('aria-pressed', 'true');
  expect(seen.at(-1)!.searchParams.get('status')).toBe('PENDING');

  await page.getByTestId('status-PROCESSING').click();
  await expect(page.getByTestId('state-empty')).toContainText(
    'Không có sự kiện nào đang được xử lý.'
  );

  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect.poll(() => seen.length).toBe(4);
  expect(seen[3].searchParams.get('status')).toBe('PROCESSING');
  await expect(page.getByTestId('state-empty')).toBeVisible();
});

test('pages through a large backlog and recovers from a page past the end', async ({ page }) => {
  const total = counts(120);
  let shrink = false;
  const seen = await serve(page, (url) => {
    const n = Number(url.searchParams.get('page'));
    if (shrink && n === 3) return list([], counts(60), 'FAILED', 3);
    const size = n === 3 ? 20 : 50;
    const rows = Array.from({ length: size }, (_, i) => event((n - 1) * 50 + i + 1));
    return list(rows, total, 'FAILED', n);
  });

  await expect(page.getByTestId('outbox-table').locator('tbody tr')).toHaveCount(50);
  await expect(page.getByText('Trang 1 / 3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Trang trước' })).toBeDisabled();

  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByText('Trang 2 / 3')).toBeVisible();
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId('outbox-table').locator('tbody tr')).toHaveCount(20);
  await expect(page.getByRole('button', { name: 'Trang sau' })).toBeDisabled();

  await page.getByRole('button', { name: 'Trang trước' }).click();
  await expect(page.getByText('Trang 2 / 3')).toBeVisible();
  expect(seen.map((u) => u.searchParams.get('page'))).toEqual(['1', '2', '3', '2']);

  // The backlog drained while the operator was reading: page 3 is now past the end.
  shrink = true;
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId('state-empty')).toContainText('Trang này không còn sự kiện nào');
  await page.getByRole('button', { name: 'Về trang đầu' }).click();
  await expect(page.getByText('Trang 1 / 3')).toBeVisible();
  expect(seen.at(-1)!.searchParams.get('page')).toBe('1');
});

test('a slow answer for the previous status never replaces the newer one', async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const c = counts(1, 1);
  await serve(page, async (url) => {
    if (url.searchParams.get('status') === 'FAILED') {
      await held;
      return list([event(1)], c);
    }
    return list([event(2, { status: 'PENDING' })], c, 'PENDING');
  });
  allow(page);
  await expect(page.getByRole('status')).toBeVisible();
  await page.getByTestId('status-PENDING').click();
  await expect(page.getByTestId(`outbox-row-${event(2).id}`)).toBeVisible();
  release();
  await page.waitForTimeout(200);
  await expect(page.getByTestId(`outbox-row-${event(1).id}`)).toHaveCount(0);
  await expect(page.getByTestId('status-PENDING')).toHaveAttribute('aria-pressed', 'true');
});
