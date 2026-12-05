import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import {
  AUTHOR,
  ORIGIN,
  allow,
  failure,
  list,
  policy,
  problems,
  registerClaimsHarness,
  roles,
  serve,
} from './claim-policies-harness';

registerClaimsHarness();

// FEAT-CLP-01 Slice B2, round 2: a stale tab's 401 never drops a newer sign-in, no request starts
// with a token that is no longer stored, and a 403 locks the open form at its status line.
const TITLE = 'Tạo bản nháp chính sách khiếu nại';
const stored = (page: Page) => page.evaluate(() => localStorage.getItem('shipde_token'));
const swapToken = (page: Page) =>
  page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));

async function openFilledForm(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click();
  const sheet = page.getByRole('dialog', { name: TITLE });
  await sheet.getByLabel('Hãng vận chuyển').selectOption('GHTK');
  await sheet.getByLabel('Loại khiếu nại').selectOption('LOST');
  await sheet.getByLabel('Bắt đầu tính hạn từ').selectOption('PICKED_UP');
  await sheet.getByLabel('Số ngày khiếu nại').fill('30');
  await sheet.getByLabel('Video đóng gói').check();
  await sheet.getByLabel('Nguồn chính sách').fill('Hợp đồng GHTK 2026, điều 7');
  await sheet.getByLabel('Hiệu lực từ ngày').fill('2026-12-01');
  return sheet;
}

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}/api/v1/roles`, (r) => r.fulfill({ json: roles(AUTHOR) }));
});

test('a create outcome never refreshes the list with a token another tab replaced', async ({
  page,
}) => {
  allow(page, 503, 401);
  // Round 4: a replaced answer is decided at its status line and its body read is cancelled.
  problems.get(page)!.aborts = true;
  let reads = 0;
  await serve(page, async (_url, route) => {
    if (route.request().method() === 'POST') {
      await swapToken(page);
      return failure(503, 'SERVICE_UNAVAILABLE');
    }
    reads += 1;
    return reads === 1 ? list([policy(1)]) : failure(401, 'SESSION_INVALID');
  });
  const sheet = await openFilledForm(page);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(sheet.getByTestId('draft-outcome')).toContainText('có thể đã được tạo');
  // Since round 7 an outcome after an owner change refreshes nothing: only the sending form shows
  // the replaced session (the list keeps its earlier read).
  await expect(sheet.getByTestId('draft-outcome')).toContainText('lần đăng nhập khác');
  expect(await stored(page)).toBe('newer-token');
  expect(reads).toBe(1);
  await expect(page.getByTestId('signed-out')).toHaveCount(0);
});

test('a list 401 for a token another tab replaced keeps the newer sign-in', async ({ page }) => {
  allow(page, 401);
  // Round 4: a replaced answer is decided at its status line and its body read is cancelled.
  problems.get(page)!.aborts = true;
  await serve(page, async () => {
    await swapToken(page);
    // Round 4: a replaced answer is decided at its status line, so only the header id is kept.
    return { ...failure(401, 'SESSION_INVALID'), headers: { 'x-correlation-id': 'h-401' } };
  });
  await expect(page.getByTestId('state-session-replaced')).toContainText('h-401');
  await expect(page.getByTestId('state-session-replaced')).not.toContainText('corr-401');
  expect(await stored(page)).toBe('newer-token');
  await expect(page.getByTestId('signed-out')).toHaveCount(0);
});

test('a save after another tab replaced the token sends nothing', async ({ page }) => {
  const posts: string[] = [];
  await serve(page, (_url, route) => {
    if (route.request().method() === 'POST') posts.push(route.request().url());
    return list([policy(1)]);
  });
  const sheet = await openFilledForm(page);
  await swapToken(page);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(sheet.getByTestId('draft-outcome')).toContainText('lần đăng nhập khác');
  await expect(sheet.getByRole('button', { name: 'Lưu bản nháp' })).toBeDisabled();
  expect(posts).toEqual([]);
  expect(await stored(page)).toBe('newer-token');
});

test('a 403 whose body stalls locks the open form at the status line', async ({ page }) => {
  await serve(page, () => list([policy(1)]));
  // Route.fulfill cannot hold a body open, so this in-page stub answers the POST with 403 headers
  // and a body that arrives only when the test releases it.
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    const w = window as unknown as { release403: (text: string) => void };
    window.fetch = (input, init) => {
      if (init?.method !== 'POST') return real(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          w.release403 = (text) => {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          };
        },
      });
      const headers = { 'content-type': 'application/json', 'x-correlation-id': 'h-403' };
      return Promise.resolve(new Response(body, { status: 403, headers }));
    };
  });
  const sheet = await openFilledForm(page);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  const outcome = sheet.getByTestId('draft-outcome');
  await expect(outcome).toContainText('chưa được cấp quyền soạn');
  await expect(outcome).toContainText('h-403');
  await expect(sheet.getByText('Đang lưu bản nháp')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Lưu bản nháp' })).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as { release403: (text: string) => void }).release403(
      JSON.stringify({ error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'corr-403-body' } })
    )
  );
  await expect(outcome).toContainText('corr-403-body');
  await expect(outcome).not.toContainText('h-403');
});

test('a permission re-check after another tab replaced the token sends nothing', async ({
  page,
}) => {
  allow(page, 503);
  const sent: string[] = [];
  let meCalls = 0;
  await page.route(`${ORIGIN}/api/v1/me`, (route) => {
    meCalls += 1;
    sent.push(`me ${route.request().headers().authorization}`);
    return meCalls === 1
      ? route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE' } } })
      : route.fulfill({ json: { data: { role: 'ACCOUNTANT', custom_role_id: null } } });
  });
  await page.route(`${ORIGIN}/api/v1/roles`, (route) => {
    sent.push(`roles ${route.request().headers().authorization}`);
    return route.fulfill({ json: roles(AUTHOR) });
  });
  await serve(page, () => list([policy(1)]));
  const recheck = page.getByRole('button', { name: 'Kiểm tra lại quyền' });
  await expect(recheck).toBeVisible();
  const before = sent.length;
  await swapToken(page);
  await recheck.click();
  await expect(page.getByTestId('draft-session-replaced')).toContainText('lần đăng nhập khác');
  expect(sent.slice(before)).toEqual([]);
  expect(await stored(page)).toBe('newer-token');
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toHaveCount(0);
});

// Round 3: /me and /roles are judged one by one as each answers, so a 401 for the stored token
// signs out at once even when /roles fails at the network layer or never answers.
for (const [name, roleAnswer] of [
  ['fails at the network layer', (route: Route) => route.abort('aborted')],
  ['never answers', () => new Promise<void>(() => {})],
] as const) {
  test(`a /me 401 signs out even when /roles ${name}`, async ({ page }) => {
    allow(page, 401);
    problems.get(page)!.aborts = true;
    await page.route(`${ORIGIN}/api/v1/me`, (route) =>
      route.fulfill(failure(401, 'SESSION_INVALID'))
    );
    await page.route(`${ORIGIN}/api/v1/roles`, roleAnswer);
    await serve(page, () => list([policy(1)]));
    await expect(page.getByTestId('signed-out')).toContainText('corr-401');
    expect(await stored(page)).toBeNull();
    await expect(page.getByRole('button', { name: 'Kiểm tra lại quyền' })).toHaveCount(0);
  });
}

// Round 4 repro: /me drops its connection, another tab replaces the token, then /roles answers
// 401 headers and keeps its body open. The replaced session is decided at the status line, so
// the permission check shows the reload hint instead of staying in `checking`.
test('a /roles 401 whose body stalls after another tab replaced the token shows replaced', async ({
  page,
}) => {
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/me')) return Promise.reject(new TypeError('Failed to fetch'));
      if (!url.endsWith('/api/v1/roles')) return real(input, init);
      localStorage.setItem('shipde_token', 'newer-token');
      const body = new ReadableStream<Uint8Array>({ start() {} });
      const headers = { 'content-type': 'application/json', 'x-correlation-id': 'h-401' };
      return Promise.resolve(new Response(body, { status: 401, headers }));
    };
  });
  await serve(page, () => list([policy(1)]));
  await expect(page.getByTestId('draft-session-replaced')).toContainText('lần đăng nhập khác');
  expect(await stored(page)).toBe('newer-token');
  await expect(page.getByTestId('signed-out')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toHaveCount(0);
});

test('a list 403 after an unknown create outcome keeps the held command and its retry', async ({
  page,
}) => {
  // Round 5: the refresh after a 503 answers 403; the create part must not unmount with the list.
  allow(page, 503, 403);
  const bodies: string[] = [];
  let reads = 0;
  await serve(page, (_url, route) => {
    if (route.request().method() === 'POST') {
      bodies.push(route.request().postData() ?? '');
      return bodies.length === 1
        ? failure(503, 'SERVICE_UNAVAILABLE')
        : {
            status: 201,
            json: {
              data: policy(3, JSON.parse(bodies[0])),
              meta: { correlation_id: 'corr-retry' },
            },
          };
    }
    reads += 1;
    return reads === 1 ? list([policy(1)]) : failure(403, 'FORBIDDEN');
  });
  const sheet = await openFilledForm(page);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  const outcome = sheet.getByTestId('draft-outcome');
  await expect(outcome).toContainText('có thể đã được tạo');
  await expect(sheet.getByLabel('Nguồn chính sách')).toHaveValue('Hợp đồng GHTK 2026, điều 7');
  await expect(sheet.getByLabel('Nguồn chính sách')).toBeDisabled();
  await outcome.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('draft-created')).toContainText('corr-retry');
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
});

test('a save that fails at the network layer after another tab switched shop and back locks as replaced', async ({
  page,
}) => {
  // Round 9: shop A→B→A in another tab, then the POST fails before any headers. The store dropped
  // the command, so the form shows the replaced session (the draft may exist, reload), never
  // "Thử lại" for a command nothing could resend.
  problems.get(page)!.aborts = true;
  const posts: string[] = [];
  await serve(page, async (_url, route) => {
    if (route.request().method() !== 'POST') return list([policy(1)]);
    posts.push(route.request().postData() ?? '');
    await page.evaluate(() => {
      const shop = (id: string) => JSON.stringify({ id, name: 'Shop' });
      const hop = (oldValue: string, newValue: string) => {
        localStorage.setItem('shipde_merchant', newValue);
        const init = { key: 'shipde_merchant', oldValue, newValue };
        window.dispatchEvent(new StorageEvent('storage', init));
      };
      hop(shop('m1'), shop('m2'));
      hop(shop('m2'), shop('m1'));
    });
    await route.abort('aborted');
  });
  const sheet = await openFilledForm(page);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  const outcome = sheet.getByTestId('draft-outcome');
  await expect(outcome).toContainText('lần đăng nhập khác');
  await expect(outcome).toContainText('có thể đã được tạo');
  await expect(sheet.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Lưu bản nháp' })).toBeDisabled();
  expect(posts).toHaveLength(1);
  expect(await stored(page)).toBe('session-token');
  await expect(page.getByTestId('signed-out')).toHaveCount(0);
});
