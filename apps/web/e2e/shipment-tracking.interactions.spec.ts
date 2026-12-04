import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  allow,
  allowAbort,
  event,
  failure,
  ok,
  registerTrackingHarness,
  SECRET,
  serve,
  tracking,
} from './shipment-tracking-harness';

registerTrackingHarness();

test('shows current state, freshness and the timeline newest first; refresh re-reads', async ({
  page,
}) => {
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const later = event(2, {
    raw_status: 'Đang giao hàng <b>ca chiều</b>',
    occurred_at: '2026-12-03T02:00:00Z',
    received_at: '2026-12-03T02:10:00Z',
    source: 'POLLING',
  });
  const first = tracking({
    events: [later, event(1, { normalized_status: 'IN_TRANSIT', raw_status: 'transporting' })],
    events_total: 2,
    freshness: { state: 'FRESH', last_received_at: '2026-12-03T02:10:00Z', stale_after_hours: 24 },
    recorded_status: 'IN_TRANSIT',
  });
  const seen = await serve(page, async (n) => {
    if (n === 2) await held;
    return n === 1
      ? ok(first)
      : ok(
          tracking({
            current_status: 'DELIVERED',
            events_total: 1,
            freshness: {
              state: 'FINAL',
              last_received_at: '2026-12-03T01:05:00Z',
              stale_after_hours: 24,
            },
          }),
          'corr-2'
        );
  });
  await expect(page.getByTestId('tracking-code')).toHaveText('GHNLM8X2K9');
  await expect(page.getByTestId('tracking-current')).toHaveText('Đang giao hàng');
  await expect(page.getByTestId('tracking-summary')).toContainText('Theo sự kiện xảy ra lúc');
  await expect(page.getByTestId('tracking-recorded')).toContainText('Đang vận chuyển');
  await expect(page.getByTestId('tracking-freshness')).toHaveText('Thông tin mới');
  // 02:10Z received, read at 03:00Z on the server clock.
  await expect(page.getByTestId('tracking-last-received')).toContainText('50 phút trước');
  const rows = page.getByTestId('tracking-events').getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Đang giao hàng <b>ca chiều</b>');
  await expect(rows.nth(0)).toContainText('Hệ thống hỏi hãng (polling)');
  await expect(rows.nth(0)).toContainText('09:00');
  await expect(rows.nth(1)).toContainText('Đang vận chuyển');
  await expect(rows.nth(1)).toContainText('Hãng gửi về (webhook)');
  await expect(page.getByTestId('tracking-truncated')).toHaveCount(0);
  await expect(page.getByText('corr-200')).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  const refresh = page.getByTestId('tracking-refresh');
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveText('Đang làm mới…');
  await refresh.click({ force: true });
  // The shown timeline stays until the new answer arrives; no second refresh was sent.
  await expect(page.getByTestId('tracking-current')).toHaveText('Đang giao hàng');
  expect(seen.count).toBe(2);
  release();
  await expect(page.getByTestId('tracking-current')).toHaveText('Đã giao');
  await expect(page.getByTestId('tracking-freshness')).toHaveText('Đã kết thúc hành trình');
  await expect(page.getByTestId('tracking-recorded')).toContainText('Đang giao hàng');
  await expect(refresh).toBeEnabled();
  expect(seen.count).toBe(2);
});

test('stale, no-event and truncated timelines say so', async ({ page }) => {
  const stale = tracking({
    freshness: { state: 'STALE', last_received_at: '2026-12-01T21:00:00Z', stale_after_hours: 24 },
    events_total: 230,
    events_truncated: true,
  });
  const none = tracking({
    current_status: 'PICKING',
    recorded_status: 'PICKING',
    current_status_source: 'SHIPMENT_RECORD',
    current_status_at: null,
    freshness: { state: 'NO_EVENTS', last_received_at: null, stale_after_hours: 24 },
    events: [],
    events_total: 0,
  });
  await serve(page, (n) => ok(n === 1 ? stale : none));
  await expect(page.getByTestId('tracking-freshness')).toHaveText('Có thể đã cũ');
  await expect(page.getByTestId('tracking-summary')).toContainText('Đã hơn 24 giờ chưa nhận tin');
  await expect(page.getByTestId('tracking-last-received')).toContainText('30 giờ trước');
  await expect(page.getByTestId('tracking-truncated')).toContainText('1 sự kiện mới nhất');
  await expect(page.getByTestId('tracking-truncated')).toContainText('230');
  await page.getByTestId('tracking-refresh').click();
  await expect(page.getByTestId('tracking-freshness')).toHaveText('Chưa có tin từ hãng');
  await expect(page.getByTestId('tracking-current')).toHaveText('Đang lấy hàng');
  await expect(page.getByTestId('tracking-summary')).toContainText(
    'Theo trạng thái lưu trên vận đơn'
  );
  await expect(page.getByTestId('tracking-last-received')).toHaveText('Chưa nhận');
  await expect(page.getByTestId('tracking-empty')).toBeVisible();
  await expect(page.getByTestId('tracking-recorded')).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

for (const [status, testId, title] of [
  [403, 'tracking-forbidden', 'Bạn không có quyền xem hành trình vận đơn (403)'],
  [404, 'tracking-not_found', 'Không tìm thấy vận đơn'],
] as const) {
  test(`${status} hides the journey from the status line alone, with no retry`, async ({
    page,
  }) => {
    allow(page, status);
    await serve(page, () => failure(status));
    const panel = page.getByTestId(testId);
    await expect(panel).toContainText(title);
    await expect(panel).toContainText(`corr-${status}`);
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(page.getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('tracking-events')).toHaveCount(0);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

test('401 signs out the session that asked and offers sign-in', async ({ page }) => {
  allow(page, 401);
  allowAbort(page);
  await serve(page, () => failure(401));
  const panel = page.getByTestId('tracking-session');
  await expect(panel).toContainText('Phiên đăng nhập không còn hiệu lực');
  // Logout remounted the screen outside the shell, as AppShell does; the 401 id survives it.
  await expect(page.getByTestId('shell-wrapped')).toHaveCount(0);
  await expect(panel).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  const signIn = panel.getByRole('link', { name: 'Đăng nhập lại' });
  await expect(signIn).toHaveAttribute('href', '/');
  await signIn.click();
  await expect(page).toHaveURL('http://tracking.test/');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('sign-in after a 401 keeps a newer session signed in from another tab', async ({ page }) => {
  allow(page, 401);
  allowAbort(page);
  await serve(page, () => failure(401));
  const panel = page.getByTestId('tracking-session');
  await expect(panel).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  // Another tab signs in while this one still offers "Đăng nhập lại".
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u2', full_name: 'Tab khác' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'newer-token');
  });
  await panel.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect(page).toHaveURL('http://tracking.test/');
  await expect(page.getByTestId('tracking-session')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
  expect(await page.evaluate(() => localStorage.getItem('shipde_user'))).not.toBeNull();
});

test('an answer for a session replaced in another tab is hidden and clears nothing', async ({
  page,
}) => {
  allow(page, 401);
  // The stale 401 body is never read; "Tải lại trang" drops it, which Chromium may report as failed.
  allowAbort(page);
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  await serve(page, async () => {
    await held;
    return failure(401);
  });
  await expect(page.getByTestId('tracking-loading')).toBeVisible();
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
  release();
  const panel = page.getByTestId('tracking-session_changed');
  await expect(panel).toContainText('Phiên đăng nhập đã thay đổi ở tab khác');
  // D11.3 (review round 4): nothing from the stale answer is shown, not even its lookup code.
  await expect(panel).not.toContainText('corr-401');
  await expect(panel).not.toContainText('Mã tra cứu');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
  await panel.getByRole('button', { name: 'Tải lại trang' }).click();
  // The reload starts from the bare host page with the newer session still stored.
  await expect(page.getByTestId('tracking-session_changed')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
});

test('server errors and off-contract answers show an error with retry', async ({ page }) => {
  allow(page, 503);
  // The 503 body is never read; "Thử lại" aborts that request, which Chromium may report as failed.
  allowAbort(page);
  const seen = await serve(page, (n) =>
    n === 1
      ? failure(503)
      : n === 2
        ? ok(tracking({ events: [{ ...event(1), raw_payload: { phone: '0900000000' } }] }))
        : ok()
  );
  const panel = page.getByTestId('tracking-unavailable');
  await expect(panel).toContainText('Không tải được hành trình vận đơn');
  await expect(panel).toContainText('corr-503');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(panel).toContainText('corr-200');
  await expect(page.getByText('0900000000')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('tracking-current')).toHaveText('Đang giao hàng');
  expect(seen.count).toBe(3);
});
