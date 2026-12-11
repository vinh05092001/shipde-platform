import { test, expect } from '@playwright/test';
import {
  ORIGIN,
  SECRET,
  allow,
  entry,
  failure,
  list,
  problems,
  registerLedgerHarness,
  serve,
} from './cod-ledger-harness';

registerLedgerHarness();

async function revealReference(panel: import('@playwright/test').Locator, reference: string) {
  const code = panel.getByText(reference, { exact: true });
  await expect(code).toBeHidden();
  await panel.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(code).toBeVisible();
}

test('403 is decided by its status alone and never shows server text', async ({ page }) => {
  allow(page, 403);
  // An unreadable body still locks the screen; the header carries the support id.
  await serve(page, () => ({
    status: 403,
    headers: { 'x-correlation-id': 'corr-403-header' },
    contentType: 'application/json',
    body: `{"error":{"message":"${SECRET}"`,
  }));
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toContainText('chưa được cấp quyền xem và kiểm tra đối soát COD');
  await revealReference(forbidden, 'corr-403-header');
  await expect(page.getByTestId('ledger-table')).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(forbidden.getByRole('link', { name: 'Về bảng điều khiển' })).toHaveAttribute(
    'href',
    '/'
  );
});

test('an empty ledger explains what a line is', async ({ page }) => {
  await serve(page, () => list([]));
  await expect(page.getByTestId('state-empty')).toContainText('Chưa có vận đơn COD nào đã giao');
  await expect(page.getByRole('button', { name: 'Trang sau' })).toBeDisabled();
});

test('401 for the current session signs out and keeps the correlation id', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'));
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut.getByTestId('state-unauthenticated')).toBeVisible();
  await revealReference(signedOut, 'corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toBeNull();
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(signedOut.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/');
});

test('a sign-in elsewhere discards the 401 code before Back to the ledger', async ({ page }) => {
  const sid = '22222222-2222-4222-8222-222222222222';
  const exp = 4102444800;
  const accessToken = `v1.${Buffer.from(JSON.stringify({ sid, exp })).toString('base64url')}.fixture`;
  // Codex round 2 repro: A's ledger gets a 401; sign in as B and sign out on another screen
  // without opening the ledger, then go Back to it. A's lookup code must be gone (D14).
  allow(page, 401);
  await page.route(`${ORIGIN}/auth/login`, (route) =>
    route.fulfill({
      json: {
        data: {
          status: 'AUTHENTICATED',
          access_token: accessToken,
          user: { id: 'u2', full_name: 'Kế toán B' },
          merchant: { id: 'm2', name: 'Shop B' },
        },
      },
    })
  );
  await serve(page, () => failure(401, 'SESSION_INVALID'));
  const signedOut = page.getByTestId('signed-out');
  await revealReference(signedOut, 'corr-401');
  type Auth = { login: (id: string, pass: string) => Promise<unknown>; logout: () => void };
  const show = (ledger: boolean) =>
    window.dispatchEvent(new CustomEvent('harness:ledger', { detail: ledger }));
  await page.evaluate(show, false);
  await expect(page.getByTestId('elsewhere')).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { harnessAuth: Auth }).harnessAuth.login('b@shop.vn', 'secret')
  );
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('shipde_session_ref')))
    .toBe(`cookie-session.${sid}.${exp}`);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  // B's shell navigation must have loaded: signing out aborts its /me and /roles reads.
  await expect(
    page
      .getByRole('navigation', { name: 'Điều hướng chính' })
      .getByRole('link', { name: 'Sổ COD theo vận đơn', exact: true })
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as { harnessAuth: Auth }).harnessAuth.logout());
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('shipde_session_ref')))
    .toBeNull();
  await page.evaluate(show, true);
  await expect(signedOut.getByTestId('state-unauthenticated')).toBeVisible();
  await expect(signedOut).not.toContainText('corr-401');
});

test('a 401 signs out at its status line with the header id; the late body id replaces it', async ({
  page,
}) => {
  // The 401 status line arrives at once with its header id; the body is held until released.
  await page.evaluate((origin) => {
    const real = window.fetch.bind(window);
    const w = window as unknown as { releaseBody: (text: string) => void; listCalls: number };
    w.listCalls = 0;
    window.fetch = (input, init) => {
      if (!String(input).startsWith(`${origin}/api/v1/cod-ledger`)) return real(input, init);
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
        new Response(body, {
          status: 401,
          headers: { 'content-type': 'application/json', 'x-correlation-id': 'corr-401-header' },
        })
      );
    };
  }, ORIGIN);
  await serve(page, () => list([]));
  // AppShell dropped its frame and remounted the page; the header id is shown before the body.
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut.getByTestId('state-unauthenticated')).toBeVisible();
  await revealReference(signedOut, 'corr-401-header');
  expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toBeNull();
  await page.evaluate(
    (json) => (window as unknown as { releaseBody: (text: string) => void }).releaseBody(json),
    JSON.stringify(failure(401, 'SESSION_INVALID').json)
  );
  // The body was still read after logout and its id replaces the header id.
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeVisible();
  await expect(signedOut).not.toContainText('corr-401-header');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { listCalls: number }).listCalls)).toBe(1);
});

test('a stale tab 401 does not sign out the newer session', async ({ page }) => {
  allow(page, 401);
  await serve(page, async () => {
    // Another tab signed in again while this request was in flight.
    await page.evaluate(() => localStorage.setItem('shipde_session_ref', 'newer-token'));
    return failure(401, 'SESSION_INVALID');
  });
  const stale = page.getByTestId('state-stale-session');
  await expect(stale).toContainText('một tab khác đã đăng nhập lại');
  await revealReference(stale, 'corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toBe('newer-token');
  await expect(stale.getByRole('button', { name: 'Tải lại trang' })).toBeEnabled();
});

test('400 offers to clear the filter and reloads without it', async ({ page }) => {
  allow(page, 400);
  const seen = await serve(page, (url) =>
    url.searchParams.has('carrier_code') ? failure(400, 'VALIDATION_ERROR') : list([entry(1)])
  );
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  const invalid = page.getByTestId('state-validation');
  await expect(invalid).toContainText('Bộ lọc không hợp lệ');
  await revealReference(invalid, 'corr-400');
  await invalid.getByRole('button', { name: 'Xoá bộ lọc và tải lại' }).click();
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();
  expect(seen.at(-1)!.searchParams.has('carrier_code')).toBe(false);
});

test('503 and an off-contract line show an error with retry, never partial data', async ({
  page,
}) => {
  allow(page, 503);
  // A MATCHED line whose difference contradicts its amounts must not be shown as a figure.
  const contradictory = entry(9, { difference_vnd: 10000 });
  let calls = 0;
  await serve(page, () => {
    calls += 1;
    if (calls === 1) return failure(503, 'SERVICE_UNAVAILABLE');
    if (calls === 2) return list([entry(1), contradictory], 1, 'corr-bad');
    return list([entry(1)]);
  });
  const error = page.getByTestId('state-error');
  await expect(error).toContainText('Chưa tải được sổ COD. Dữ liệu không thay đổi.');
  await revealReference(error, 'corr-503');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await revealReference(error, 'corr-bad');
  await expect(page.getByTestId('ledger-table')).toHaveCount(0);
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();
});

test('an older answer never replaces the newest filter', async ({ page }) => {
  problems.get(page)!.aborts = true;
  let releaseFirst!: () => void;
  const first = new Promise<void>((done) => (releaseFirst = done));
  await serve(page, async (url) => {
    if (url.searchParams.get('carrier_code') === 'GHTK') return list([]);
    await first;
    return list([entry(1)]);
  });
  await page.getByLabel('Hãng vận chuyển').selectOption('GHTK');
  await expect(page.getByTestId('state-empty')).toContainText(
    'Không có vận đơn COD nào của hãng này'
  );
  releaseFirst();
  await page.waitForTimeout(100);
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toHaveCount(0);
});
