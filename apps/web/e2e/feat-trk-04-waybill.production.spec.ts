import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const waybill = 'TEST-TRK-04';
const indexPath = '/tracking';
const path = '/tracking/test-trk-04';
const shipment = '11111111-1111-4111-8111-111111111111';
const newest = {
  id: '33333333-3333-4333-8333-333333333333',
  raw_status: 'transporting',
  normalized_status: 'IN_TRANSIT',
  occurred_at: '2026-12-06T01:00:00Z',
  received_at: '2026-12-06T01:05:00Z',
  source: 'WEBHOOK',
};
const older = {
  ...newest,
  id: '44444444-4444-4444-8444-444444444444',
  raw_status: 'picked',
  normalized_status: 'PICKING',
  occurred_at: '2026-12-05T01:00:00Z',
  received_at: '2026-12-05T01:05:00Z',
};
const meta = { correlation_id: 'fixture-trk-04' };
function timeline(empty: boolean) {
  return {
    meta: { ...meta, evaluated_at: '2026-12-06T02:00:00Z' },
    data: {
      shipment_id: shipment,
      order_id: '22222222-2222-4222-8222-222222222222',
      carrier_code: 'GHN',
      tracking_code: waybill,
      current_status: empty ? 'PICKING' : newest.normalized_status,
      current_status_source: empty ? 'SHIPMENT_RECORD' : 'EVENT',
      current_status_at: empty ? null : newest.occurred_at,
      recorded_status: 'PICKING',
      freshness: {
        state: empty ? 'NO_EVENTS' : 'FRESH',
        last_received_at: empty ? null : newest.received_at,
        stale_after_hours: 24,
      },
      events: empty ? [] : [newest],
      events_total: empty ? 0 : 2,
      events_truncated: !empty,
    },
  };
}

function terminalTimeline() {
  const delivered = {
    ...newest,
    normalized_status: 'DELIVERED',
    raw_status: 'delivered',
  };
  return {
    meta: { ...meta, evaluated_at: '2026-12-06T02:00:00Z' },
    data: {
      shipment_id: shipment,
      order_id: '22222222-2222-4222-8222-222222222222',
      carrier_code: 'GHN',
      tracking_code: waybill,
      current_status: 'DELIVERED',
      current_status_source: 'EVENT',
      current_status_at: delivered.occurred_at,
      recorded_status: 'DELIVERED',
      freshness: {
        state: 'FINAL',
        last_received_at: delivered.received_at,
        stale_after_hours: 24,
      },
      events: [delivered],
      events_total: 1,
      events_truncated: false,
    },
  };
}

type Reply = { status?: number; json: unknown };

async function intercept(page: Page, origin: string, lookup: (url: URL) => Promise<Reply>) {
  const token =
    'fixture.' +
    Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url') +
    '.fixture';
  await page.addInitScript((token) => {
    localStorage.setItem('shipde_token', token);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'fixture-staff', role: 'OPS_CSKH', full_name: 'Nhân viên thử nghiệm' })
    );
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'fixture-shop', name: 'Cửa hàng thử nghiệm' })
    );
  }, token);
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) {
      if (url.origin === origin) {
        expect(['GET', 'HEAD']).toContain(req.method());
        return route.continue();
      }
      if (url.origin === 'https://fonts.googleapis.com')
        return route.fulfill({ contentType: 'text/css', body: '' });
      return route.abort();
    }
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization, accept, x-request-id',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(req.method()).toBe('GET');
    expect(req.headers().authorization).toBe('Bearer ' + token);
    if (url.pathname === '/api/v1/me')
      return route.fulfill({ headers, json: { data: { role: 'OPS_CSKH' } } });
    if (url.pathname === '/api/v1/roles')
      return route.fulfill({
        headers,
        json: {
          data: {
            roles: [
              {
                id: 'fixture-role',
                code: 'OPS_CSKH',
                is_system: true,
                permissions: [{ code: 'shipment:track_exceptions' }],
              },
            ],
          },
        },
      });
    if (url.pathname === `/api/v1/shipments/${shipment}/tracking/events`) {
      expect(Object.fromEntries(url.searchParams)).toEqual({ before: newest.id, limit: '50' });
      return route.fulfill({
        headers,
        json: {
          meta: { ...meta, page_size: 50 },
          data: {
            shipment_id: shipment,
            events: [older],
            next_cursor: null,
          },
        },
      });
    }
    expect(url.pathname).toBe('/api/v1/tracking/waybills/' + waybill);
    return route.fulfill({ headers, ...(await lookup(url)) });
  });
}

async function capture(page: Page, info: TestInfo, state: string, focus?: Locator) {
  if (focus) {
    await expect(focus).toBeFocused();
    await expect(focus).toBeInViewport();
    expect(await focus.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
  }
  const overflow = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('#shell-content, main')]
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map((el) => el.tagName)
  );
  expect(overflow).toEqual([]);
  const screenshot = info.outputPath(state + '.png');
  await page.screenshot({ path: screenshot });
  await info.attach(state, { path: screenshot, contentType: 'image/png' });
  const result = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(result.violations).toEqual([]);
}

async function enterForm(page: Page) {
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Đến nội dung chính' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  if (
    await page
      .getByRole('button', { name: 'Làm mới' })
      .evaluateAll((elements) => elements.includes(document.activeElement as HTMLElement))
  ) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Xem vận đơn' })).toBeFocused();
    await page.keyboard.press('Tab');
  }
  await expect(page.getByRole('textbox', { name: 'Mã vận đơn', exact: true })).toBeFocused();
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`FEAT-TRK-04 production ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, serviceWorkers: 'block' });

    test('index route /tracking idle, empty and terminal results', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(90_000);
      let calls = 0;
      await intercept(page, new URL(baseURL!).origin, async () => {
        calls++;
        return calls === 1 ? { json: timeline(true) } : { json: terminalTimeline() };
      });

      await page.goto(indexPath, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
      await expect(page.getByRole('heading', { level: 1, name: 'Tra vận đơn' })).toBeVisible();
      await expect(page.getByText(/SCR-TRACK-01/)).toHaveCount(0);
      await expect(page.getByTestId('waybill-tracking-result')).toHaveCount(0);
      await enterForm(page);
      const input = page.getByRole('textbox', { name: 'Mã vận đơn', exact: true });
      await expect(input).toHaveValue('');
      expect(calls).toBe(0);
      await capture(page, info, 'tracking-index-idle', input);

      await page.getByRole('button', { name: 'Tra vận đơn' }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: 'Vui lòng nhập mã vận đơn cần tra cứu.' })
      ).toBeVisible();
      expect(calls).toBe(0);

      await input.fill(' test-trk-04 ');
      await page.getByRole('button', { name: 'Tra vận đơn' }).click();
      await expect(page.getByTestId('waybill-tracking-code')).toHaveText(waybill);
      await expect(page.getByTestId('waybill-freshness-badge')).toHaveText('Chưa có tin từ hãng');
      await expect(page.getByTestId('tracking-empty')).toContainText(
        'Chưa có sự kiện hành trình nào'
      );
      await expect(page.getByTestId('waybill-tracking-summary')).toContainText('Chưa nhận');
      await expect(page.getByTestId('waybill-load-more')).toHaveCount(0);
      await capture(page, info, 'tracking-index-empty');

      await page.getByRole('button', { name: 'Làm mới' }).click();
      await expect(page.getByTestId('waybill-freshness-badge')).toHaveText(
        'Đã kết thúc hành trình'
      );
      await expect(page.getByTestId('waybill-tracking-summary')).toContainText('Đã giao');
      await expect(page.getByTestId('waybill-freshness-badge')).toHaveAttribute(
        'title',
        'Vận đơn đã ở trạng thái cuối, không chờ thêm cập nhật hành trình.'
      );
      await expect(page.getByTestId('tracking-events').getByRole('listitem')).toHaveCount(1);
      await expect(page.getByTestId('waybill-load-more')).toHaveCount(0);
      await capture(page, info, 'tracking-index-terminal');
      expect(calls).toBe(2);
    });

    test('deep link, keyboard carrier lookup and older events', async ({ page, baseURL }, info) => {
      test.setTimeout(90_000);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const queries: string[] = [];
      await intercept(page, new URL(baseURL!).origin, async (url) => {
        queries.push(url.search);
        await pending;
        return { json: timeline(false) };
      });
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      try {
        await expect(
          page.getByRole('status').filter({ hasText: 'Đang tải hành trình vận đơn' })
        ).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
        await expect(page.getByText(/SCR-TRACK-01/)).toHaveCount(0);
        await enterForm(page);
        const input = page.getByRole('textbox', { name: 'Mã vận đơn', exact: true });
        await expect(input).toHaveValue('test-trk-04');
        await capture(page, info, 'loading-input-focused', input);
      } finally {
        release();
      }
      await expect(page.getByTestId('waybill-tracking-code')).toHaveText(waybill);
      await expect(page.getByTestId('waybill-freshness-badge')).toHaveText('Thông tin mới');
      await expect(page.getByTestId('waybill-recorded-mismatch')).toContainText('Đang lấy hàng');
      await page.keyboard.press('Tab');
      await expect(page.getByRole('combobox', { name: 'Hãng vận chuyển' })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Tab');
      const submit = page.getByRole('button', { name: 'Tra vận đơn' });
      await capture(page, info, 'ready-submit-focused', submit);
      await page.keyboard.press('Enter');
      await expect.poll(() => queries).toEqual(['', '?carrier=GHN']);
      const refresh = page.getByRole('button', { name: 'Làm mới' });
      await expect(refresh).toBeVisible();
      // The submit button is disabled during lookup. Start keyboard traversal at the field again.
      await page.getByRole('textbox', { name: 'Mã vận đơn', exact: true }).focus();
      for (const target of [
        page.getByRole('combobox'),
        submit,
        page.getByTestId('waybill-load-more'),
      ]) {
        await page.keyboard.press('Tab');
        await expect(target).toBeFocused();
      }
      await capture(page, info, 'older-events-focused', page.getByTestId('waybill-load-more'));
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('tracking-events').getByRole('listitem')).toHaveCount(2);
      await expect(page.getByTestId('tracking-events').getByRole('listitem').last()).toContainText(
        'Đang lấy hàng'
      );
      await expect(page.getByTestId('waybill-load-more')).toHaveCount(0);
      await expect(page.locator('ol li[aria-current="step"]')).toHaveCount(1);
      await capture(page, info, 'older-events-loaded');
      await expect(page).toHaveURL(/carrier=GHN/);
      await page.reload();
      await expect(page.getByRole('combobox')).toHaveValue('GHN');
      await page.getByRole('combobox').selectOption('');
      await submit.click();
      await expect(page).not.toHaveURL(/carrier=/);
      await page.goBack();
      await expect(page.getByRole('combobox')).toHaveValue('GHN');
      await expect(page.getByTestId('waybill-tracking-code')).toHaveText(waybill);
    });

    for (const [state, label] of [
      ['STALE', 'Có thể đã cũ'],
      ['FINAL', 'Đã kết thúc hành trình'],
    ] as const) {
      test(`timeline freshness ${state}`, async ({ page, baseURL }, info) => {
        const reply = state === 'FINAL' ? terminalTimeline() : timeline(false);
        if (state === 'STALE') {
          reply.data.freshness.state = 'STALE';
          reply.meta.evaluated_at = '2026-12-08T02:00:00Z';
        }
        await intercept(page, new URL(baseURL!).origin, async () => ({ json: reply }));
        await page.goto(path);
        await expect(page.getByTestId('waybill-freshness-badge')).toHaveText(label);
        if (state === 'FINAL') {
          await expect(page.getByTestId('waybill-tracking-summary')).toContainText('Đã giao');
          await expect(page.getByTestId('waybill-freshness-badge')).toHaveAttribute(
            'title',
            'Vận đơn đã ở trạng thái cuối, không chờ thêm cập nhật hành trình.'
          );
        }
        await enterForm(page);
        await capture(
          page,
          info,
          state + '-input-focused',
          page.getByRole('textbox', { name: 'Mã vận đơn', exact: true })
        );
      });
    }

    for (const [status, title] of [
      [401, 'Bạn cần đăng nhập lại'],
      [403, 'Bạn không có quyền xem nội dung này (403)'],
      [404, 'Không tìm thấy vận đơn'],
      [503, 'Không tải được hành trình vận đơn'],
    ] as const) {
      test(`safe Vietnamese ${status} state`, async ({ page, baseURL }, info) => {
        test.setTimeout(60_000);
        let calls = 0;
        await intercept(page, new URL(baseURL!).origin, async () => {
          calls++;
          return calls === 1
            ? { status, json: { error: { message: 'fixture-private-message' }, meta } }
            : { json: timeline(true) };
        });
        await page.goto(path);
        await expect(page.getByRole('alert').getByRole('heading', { name: title })).toBeVisible();
        await expect(page.getByText('fixture-private-message', { exact: false })).toHaveCount(0);
        await expect(page.getByTestId('waybill-tracking-result')).toHaveCount(0);
        await capture(page, info, `error-${status}`);
        if (status === 503) {
          await enterForm(page);
          for (const target of [
            page.getByRole('combobox'),
            page.getByRole('button', { name: 'Tra vận đơn' }),
            page.getByRole('button', { name: 'Thử lại' }),
          ]) {
            await page.keyboard.press('Tab');
            await expect(target).toBeFocused();
          }
          await capture(page, info, 'retry-focused', page.getByRole('button', { name: 'Thử lại' }));
          await page.keyboard.press('Enter');
          await expect(page.getByTestId('tracking-empty')).toContainText(
            'Chưa có sự kiện hành trình nào'
          );
          await expect(page.getByTestId('waybill-freshness-badge')).toHaveText(
            'Chưa có tin từ hãng'
          );
          await capture(page, info, 'empty-after-retry');
        }
      });
    }
  });
}
