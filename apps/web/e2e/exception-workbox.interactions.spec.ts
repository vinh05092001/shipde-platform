import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  NEXT_TOKEN,
  ORIGIN,
  SECRET,
  TOKEN,
  allow,
  failure,
  item,
  list,
  registerWorkboxHarness,
  roles,
  serve,
} from './exception-workbox-fixtures';

// FEAT-EXC-02 Slice B: SCR-EXC-01 over stubbed /me, /roles and /exceptions answers.
registerWorkboxHarness();

test('lists open cases by urgency with COD, age and owner; filters and pages', async ({ page }) => {
  const full = Array.from({ length: 50 }, (_, i) => item(i + 3, { due_state: 'ON_TRACK' }));
  const seen = await serve(page, {
    list: (url) => {
      if (url.searchParams.get('page') === '2') return list([item(99)], 2);
      if (url.searchParams.get('status') === 'RESCUED')
        return list([item(7, { status: 'RESCUED', exception_type: 'PICKUP_DELAY' })]);
      if (url.searchParams.has('type')) return list(full);
      return list([
        item(1),
        item(2, {
          due_state: 'DUE_SOON',
          cod_amount: 0,
          assigned_to: '22222222-2222-4222-8222-222222222222',
          status: 'CONTACTING',
          carrier_code: 'VIETTEL_POST',
        }),
      ]);
    },
  });
  const first = page.getByTestId(`exception-row-${item(1).id}`);
  await expect(first).toContainText('Quá hạn');
  await expect(first).toContainText('GHN000000001');
  await expect(first).toContainText('Giao thất bại');
  await expect(first).toContainText('Mới mở');
  await expect(first).toContainText('Vận đơn: Đang giao');
  await expect(first).toContainText('2 ngày 1 giờ');
  await expect(first).toContainText('1.250.000 ₫');
  await expect(first).toContainText('Chưa phân công');
  await expect(first).toContainText('03/12/2026');
  const second = page.getByTestId(`exception-row-${item(2).id}`);
  await expect(second).toContainText('Sắp đến hạn');
  await expect(second).toContainText('Viettel Post');
  await expect(second).toContainText('0 ₫');
  await expect(second).toContainText('Đã phân công');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(seen[0].searchParams.toString()).toBe('page=1&page_size=50');
  await expect(page.getByRole('button', { name: 'Trang sau' })).toBeDisabled();

  await page.getByLabel('Loại ngoại lệ').selectOption('DELIVERY_FAIL');
  await expect(page.getByTestId('exception-table').locator('tbody tr')).toHaveCount(50);
  expect(seen.at(-1)?.searchParams.get('type')).toBe('DELIVERY_FAIL');
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId(`exception-row-${item(99).id}`)).toBeVisible();
  await expect(page.getByText('Trang 2', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Trang trước' }).click();
  await expect(page.getByTestId('exception-table').locator('tbody tr')).toHaveCount(50);

  await page.getByLabel('Loại ngoại lệ').selectOption({ value: '' });
  await expect(first).toBeVisible();
  await page.getByLabel('Trạng thái').selectOption('RESCUED');
  await expect(page.getByTestId(`exception-row-${item(7).id}`)).toContainText('Đã cứu đơn');
  expect(seen.at(-1)?.searchParams.get('status')).toBe('RESCUED');
  expect(seen.at(-1)?.searchParams.has('type')).toBe(false);
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click();
  await expect(first).toBeVisible();
  expect(seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
});

test('a role without shipment:track_exceptions is forbidden before any list request', async ({
  page,
}) => {
  const seen = await serve(page, { roles: () => roles(['order:view']), list: () => list([]) });
  await expect(page.getByTestId('state-forbidden')).toContainText('theo dõi ngoại lệ');
  expect(seen).toHaveLength(0);
});

test('a list 403 locks the screen; nothing else is requested', async ({ page }) => {
  allow(page, 403);
  const seen = await serve(page, { list: () => failure(403, 'FORBIDDEN') });
  const panel = page.getByTestId('state-forbidden');
  await expect(panel).toContainText('corr-403');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(page.getByLabel('Loại ngoại lệ')).toHaveCount(0);
  await panel.getByRole('link', { name: 'Về bảng điều khiển' }).focus();
  expect(seen).toHaveLength(1);
});

test('401 signs out the session it answered and keeps the correlation id', async ({ page }) => {
  allow(page, 401);
  await serve(page, { list: () => failure(401, 'SESSION_INVALID') });
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  await expect(page.getByTestId('signed-out')).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/');
});

test('inside the real AppShell a 401 signs out at its status line and keeps the body correlation id', async ({
  page,
}) => {
  // The 401 status line arrives at once; its body is held until the test releases it.
  await page.evaluate((origin) => {
    const real = window.fetch.bind(window);
    const w = window as unknown as { releaseBody: (text: string) => void; listCalls: number };
    w.listCalls = 0;
    window.fetch = (input, init) => {
      if (!String(input).startsWith(`${origin}/api/v1/exceptions`)) return real(input, init);
      w.listCalls += 1;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          w.releaseBody = (text) => {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          };
        },
      });
      return Promise.resolve(
        new Response(body, { status: 401, headers: { 'content-type': 'application/json' } })
      );
    };
  }, ORIGIN);
  await serve(page, { list: () => list([]) }, true);
  // Signed out before the body was read: the shell is gone and the token is cleared.
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  // D10 (review round 10): the status line already shows this request's own client fallback
  // code (no x-correlation-id header here), never empty; the body's code replaces it later.
  const signedOut = page.getByTestId('signed-out');
  const statusLineCode = signedOut.locator('code');
  await expect(statusLineCode).toHaveText(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  const fallback = await statusLineCode.textContent();
  await page.evaluate(
    (json) => {
      (window as unknown as { releaseBody: (text: string) => void }).releaseBody(json);
    },
    JSON.stringify(failure(401, 'SESSION_INVALID').json)
  );
  // The page was remounted by AppShell's sign-out swap and still shows the 401's correlation id.
  await expect(statusLineCode).toHaveText('corr-401');
  await expect(signedOut).not.toContainText(fallback ?? '');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { listCalls: number }).listCalls)).toBe(1);
});

test("an older session's late 401 body cannot erase the newer session's correlation id", async ({
  page,
}) => {
  // Every 401 status line arrives at once; each body is held until the test releases it.
  await page.evaluate((origin) => {
    const real = window.fetch.bind(window);
    const w = window as unknown as { release: ((text: string) => void)[]; listAuth: string[] };
    w.release = [];
    w.listAuth = [];
    window.fetch = (input, init) => {
      if (!String(input).startsWith(`${origin}/api/v1/exceptions`)) return real(input, init);
      w.listAuth.push(new Headers(init?.headers).get('Authorization') ?? '');
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          w.release.push((text) => {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          });
        },
      });
      return Promise.resolve(
        new Response(body, { status: 401, headers: { 'content-type': 'application/json' } })
      );
    };
  }, ORIGIN);
  await serve(page, { list: () => list([]) }, true);
  // Session A is signed out at its status line; its body is still held.
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  // Session B signs in in the same tab, returns to /exceptions and also gets a 401.
  await page.evaluate(() => (window as unknown as { signIn: () => Promise<unknown> }).signIn());
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { listAuth: string[] }).listAuth))
    .toEqual([`Bearer ${TOKEN}`, `Bearer ${NEXT_TOKEN}`]);
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  const release = (index: number, correlationId: string) =>
    page.evaluate(
      ([i, json]) =>
        (window as unknown as { release: ((text: string) => void)[] }).release[Number(i)](json),
      [
        String(index),
        JSON.stringify({
          error: { code: 'SESSION_INVALID', message: SECRET, retryable: false },
          meta: { correlation_id: correlationId },
        }),
      ]
    );
  await release(1, 'corr-session-b');
  await expect(page.getByTestId('signed-out')).toContainText('corr-session-b');
  // A's body finally arrives: it is dropped and B's correlation id stays.
  await release(0, 'corr-session-a');
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  await expect(page.getByTestId('signed-out')).toContainText('corr-session-b');
  await expect(page.getByTestId('signed-out')).not.toContainText('corr-session-a');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('a stale tab 401 keeps the newer stored session and offers a reload', async ({ page }) => {
  allow(page, 401);
  await serve(page, {
    list: async () => {
      await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
      return failure(401, 'SESSION_INVALID');
    },
  });
  await expect(page.getByTestId('state-stale')).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
  await expect(page.getByRole('button', { name: 'Tải lại trang' })).toBeEnabled();
});

const envelope = (data: unknown[], meta: object = {}) => ({
  json: {
    data,
    meta: {
      correlation_id: 'c',
      page: 1,
      page_size: 50,
      evaluated_at: '2026-12-03T03:00:00Z',
      ...meta,
    },
  },
});
for (const [name, reply] of [
  ['an unknown field', envelope([{ ...item(1), recommended_action: 'CALL' }])],
  ['an impossible deadline', envelope([item(1, { deadline_at: '2026-02-30T00:00:00Z' })])],
  ['a leap second', envelope([item(1, { created_at: '2026-12-31T23:59:60Z' })])],
  ['a fractional COD', envelope([item(1, { cod_amount: 10.5 })])],
  ['a finished case in the default list', envelope([item(1, { status: 'RETURNED' })])],
  ['a missing evaluated_at', envelope([item(1)], { evaluated_at: undefined })],
] as const) {
  test(`a 200 with ${name} is an error; retry recovers`, async ({ page }) => {
    let calls = 0;
    await serve(page, { list: () => (++calls === 1 ? reply : list([item(1)])) });
    const panel = page.getByTestId('state-error');
    await expect(panel).toContainText('Chưa tải được hộp việc ngoại lệ');
    await expect(page.getByTestId('exception-table')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Thử lại' }).click();
    await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  });
}

test('400 offers clearing the filters; empty state names the next step', async ({ page }) => {
  allow(page, 400);
  const seen = await serve(page, {
    list: (url) => (url.searchParams.has('type') ? failure(400, 'VALIDATION_ERROR') : list([])),
  });
  const empty = page.getByTestId('state-empty');
  await expect(empty).toContainText('Không có ngoại lệ nào đang mở');
  await empty.getByRole('button', { name: 'Tải ngoại lệ' }).click();
  await expect.poll(() => seen.length).toBe(2);
  await expect(page.getByTestId('state-empty')).toBeVisible();
  await page.getByLabel('Loại ngoại lệ').selectOption('STATUS_MISMATCH');
  const panel = page.getByTestId('state-validation');
  await expect(panel).toContainText('corr-400');
  await panel.getByRole('button', { name: 'Xoá bộ lọc' }).click();
  await expect(page.getByTestId('state-empty')).toBeVisible();
  expect(seen.at(-1)?.searchParams.has('type')).toBe(false);
});

test('an unreadable /me shows an access error; retry checks again', async ({ page }) => {
  allow(page, 503);
  let calls = 0;
  await serve(page, {
    me: () => (++calls === 1 ? failure(503, 'SERVICE_UNAVAILABLE') : undefined),
    list: () => list([item(1)]),
  });
  const panel = page.getByTestId('state-error');
  await expect(panel).toContainText('Không kiểm tra được quyền truy cập');
  // Review round 6: the failed request's lookup code is shown with the retry.
  await expect(panel).toContainText('corr-503');
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
});

test('a dispatcher opens a case, restores focus and keeps filters through history', async ({
  page,
}) => {
  await serve(page, { list: () => list([item(1)]) });
  const carrier = page.getByLabel('Hãng vận chuyển');
  const type = page.getByLabel('Loại ngoại lệ');
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  await carrier.selectOption('GHN');
  await expect(page.getByTestId('exception-table')).toBeVisible();
  await type.selectOption('DELIVERY_FAIL');
  await expect(page).toHaveURL(/carrier_code=GHN/);
  const trigger = page.getByRole('button', { name: item(1).tracking_code });
  await trigger.click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByRole('link', { name: 'Xem hành trình' })).toHaveAttribute(
    'href',
    '/shipments/' + item(1).shipment_id + '/tracking'
  );
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  // Let the cleared list answer before Back, so no request is superseded mid-flight.
  const cleared = page.waitForResponse((r) => r.url().endsWith('/exceptions?page=1&page_size=50'));
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).first().click();
  await expect(page).not.toHaveURL(/carrier_code=/);
  await cleared;
  await expect(page.getByTestId('exception-table')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('exception-table')).toBeVisible();
  await expect(carrier).toHaveValue('GHN');
  await expect(type).toHaveValue('DELIVERY_FAIL');
});

test('the case drawer links each next step; refresh and the filter toggle act', async ({
  page,
}) => {
  const stuck = item(2, { exception_type: 'STUCK_IN_TRANSIT' });
  const seen = await serve(page, { list: () => list([item(1), stuck]) });
  const row = page.getByTestId(`exception-row-${item(1).id}`);
  await expect(row).toBeVisible();

  await row.getByRole('button', { name: item(1).tracking_code }).click();
  const detail = page.getByRole('dialog', { name: 'Chi tiết ngoại lệ' });
  await expect(row).toHaveClass(/primary-subtle/);
  await expect(detail).toContainText('1.250.000 ₫');
  await expect(detail.getByRole('link', { name: 'Phân công' })).toHaveAttribute(
    'href',
    `/exceptions/${item(1).id}/assignment`
  );
  await expect(detail.getByRole('link', { name: 'Yêu cầu giao lại' })).toHaveAttribute(
    'href',
    `/exceptions/${item(1).id}/redelivery`
  );
  await detail.getByRole('button', { name: /Đóng/ }).click();
  await expect(detail).toBeHidden();
  await expect(row).not.toHaveClass(/primary-subtle/);

  // Redelivery is offered only for a failed delivery.
  await page.getByRole('button', { name: stuck.tracking_code }).click();
  await expect(detail.getByRole('link', { name: 'Phân công' })).toBeVisible();
  await expect(detail.getByRole('link', { name: 'Yêu cầu giao lại' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  const before = seen.length;
  await page.getByRole('button', { name: 'Làm mới', exact: true }).click();
  await expect.poll(() => seen.length).toBe(before + 1);
  await expect(row).toBeVisible();

  const toggle = page.getByRole('button', { name: /^Bộ lọc/ });
  const expanded = await toggle.getAttribute('aria-expanded');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', expanded === 'true' ? 'false' : 'true');
  await expect(page.getByLabel('Loại ngoại lệ')).toBeVisible({ visible: expanded !== 'true' });
});
