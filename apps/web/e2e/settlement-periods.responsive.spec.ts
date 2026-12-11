import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  accountLabel,
  accountOptions,
  closedPeriod,
  openPeriod,
} from './settlement-periods-fixtures';

// Exercise the production route and shell CSS. An actionability click can scroll a
// clipped button into view, so measure the original list before the first click.
for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`settlement period metadata and confirmed actions at ${viewport.width}px`, async ({
    page,
  }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.fixture`);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'fixture-user', role: 'SHOP_OWNER', full_name: 'Kế toán' })
      );
      localStorage.setItem(
        'shipde_merchant',
        JSON.stringify({ id: 'fixture-shop', name: 'Cửa hàng Minh Anh' })
      );
    });
    const problems: string[] = [];
    const commands: string[] = [];
    let forbidden = false;
    page.on('pageerror', (error) => problems.push(error.message));
    // Chromium also logs the deliberately stubbed 403 on the final list request.
    page.on('console', (msg) => {
      if (
        msg.type() === 'error' &&
        !(forbidden && msg.location().url.includes('/audit-periods?') && msg.text().includes('403'))
      )
        problems.push(msg.text());
    });
    await page.route('https://fonts.googleapis.com/**', (route) =>
      route.fulfill({ contentType: 'text/css', body: '' })
    );
    await page.route('**/api/v1/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const headers = {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, idempotency-key',
      };
      const meta = { correlation_id: 'bat03-responsive' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (request.method() === 'GET') {
        if (path === '/api/v1/me')
          return route.fulfill({
            headers,
            json: { data: { id: 'fixture-user', role: 'SHOP_OWNER' } },
          });
        if (path === '/api/v1/roles')
          return route.fulfill({
            headers,
            json: {
              data: {
                roles: [
                  { id: 'fixture-role', code: 'SHOP_OWNER', is_system: true, permissions: [] },
                ],
              },
            },
          });
        if (path === '/api/v1/carrier-accounts/options')
          return route.fulfill({ headers, json: accountOptions });
        if (path === '/api/v1/audit-periods') {
          if (forbidden)
            return route.fulfill({
              status: 403,
              headers,
              json: { error: { code: 'FORBIDDEN', message: 'private-fixture' }, meta },
            });
          return route.fulfill({
            headers,
            json: { data: [openPeriod, closedPeriod], meta: { ...meta, page: 1, page_size: 50 } },
          });
        }
      }
      if (request.method() === 'POST') {
        const close = path === `/api/v1/audit-periods/${openPeriod.id}/close`;
        if (close || path === `/api/v1/audit-periods/${closedPeriod.id}/reopen`) {
          commands.push(close ? 'close' : 'reopen');
          expect(request.headers()['idempotency-key']).toBeTruthy();
          expect(request.postDataJSON()).toEqual(
            close ? {} : { reason_code: 'BANK_CORRECTION', note: 'Điều chỉnh ngân hàng' }
          );
          const data = close
            ? {
                ...openPeriod,
                status: 'CLOSED',
                closed_at: closedPeriod.closed_at,
                closed_by: closedPeriod.closed_by,
              }
            : { ...closedPeriod, status: 'OPEN', closed_at: null, closed_by: null };
          return route.fulfill({ headers, json: { data, meta } });
        }
      }
      problems.push(`${request.method()} ${path}`);
      return route.abort();
    });
    const capture = async (state: string) => {
      const path = info.outputPath(`${state}-${viewport.width}.png`);
      await page.screenshot({ path });
      await info.attach(state, { path, contentType: 'image/png' });
      // Axe's CSSOM preload refetches CSS imports over XHR and inserts an unnonced style element.
      const { violations } = await new AxeBuilder({ page })
        .options({ preload: { assets: ['media'] } })
        .analyze();
      expect(violations.map((v) => v.id)).toEqual([]);
    };
    await page.goto('/reconciliation/settlement-periods');
    const shell = page.locator('#shell-content');
    const table = page.getByRole('table');
    const open = page.getByTestId(`period-${openPeriod.id}`);
    const closed = page.getByTestId(`period-${closedPeriod.id}`);
    const close = open.getByRole('button', { name: 'Đóng kỳ' });
    const reopen = closed.getByRole('button', { name: 'Mở lại kỳ' });
    for (const action of [close, reopen]) {
      if (viewport.width === 390) await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport({ ratio: 1 });
    }
    if (viewport.width === 390) await expect(open).toHaveCSS('display', 'grid');
    expect(await shell.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    for (const [row, values] of [
      [open, ['01/11/2026 – 30/11/2026', 'Đang mở', '—']],
      [
        closed,
        [
          '01/10/2026 – 31/10/2026',
          'Đã đóng',
          new Date(closedPeriod.closed_at).toLocaleString('vi-VN', {
            timeZone: 'Asia/Ho_Chi_Minh',
          }),
        ],
      ],
    ] as const) {
      for (const value of [...values, accountLabel]) {
        const text = row.getByText(value, { exact: true }).filter({ visible: true });
        if (viewport.width === 390) await text.scrollIntoViewIfNeeded();
        await expect(text).toBeInViewport({ ratio: 1 });
      }
      await expect(
        row.getByText(openPeriod.carrier_account_id, { exact: true }).filter({ visible: true })
      ).toHaveCount(0);
    }
    for (const label of ['Tài khoản hãng', 'Trạng thái', 'Đóng lúc']) {
      if (viewport.width === 390) {
        const text = closed.getByText(label, { exact: true });
        await text.scrollIntoViewIfNeeded();
        await expect(text).toBeInViewport({ ratio: 1 });
      } else await expect(table.getByRole('columnheader', { name: label })).toBeVisible();
    }
    await capture('list');
    await close.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(await shell.evaluate((el) => el.scrollLeft)).toBe(0);
    await expect(page.locator('html')).toHaveCSS('overflow-y', 'hidden');
    await capture('close');
    expect(commands).toEqual([]);
    await dialog.getByRole('button', { name: 'Đóng kỳ' }).click();
    await expect(open.getByRole('button', { name: 'Mở lại kỳ' })).toBeVisible();
    await expect(page.getByTestId('period-notice')).toContainText('Đã đóng');
    await reopen.click();
    await dialog.getByLabel('Lý do').selectOption('BANK_CORRECTION');
    await dialog.getByLabel(/Ghi chú/).fill('Điều chỉnh ngân hàng');
    await capture('reopen');
    expect(commands).toEqual(['close']);
    await dialog.getByRole('button', { name: 'Mở lại kỳ' }).click();
    await expect(closed.getByRole('button', { name: 'Đóng kỳ' })).toBeVisible();
    await expect(page.getByTestId('period-notice')).toContainText('Đang mở');
    await expect(page.locator('html')).not.toHaveCSS('overflow-y', 'hidden');
    expect(commands).toEqual(['close', 'reopen']);
    forbidden = true;
    await page.reload();
    const forbiddenState = page.getByTestId('state-forbidden');
    const reference = forbiddenState.getByText('bat03-responsive', { exact: true });
    await expect(reference).toBeHidden();
    await forbiddenState.getByText('Chi tiết kỹ thuật').click();
    await expect(reference).toBeVisible();
    await expect(table).toHaveCount(0);
    await expect(page.getByText('private-fixture')).toHaveCount(0);
    await capture('forbidden');
    expect(problems).toEqual([]);
  });
}
