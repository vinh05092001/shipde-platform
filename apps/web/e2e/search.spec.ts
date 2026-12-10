import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { SearchResponse, SearchResultItem, SourceOrder } from '@shipde/contracts';

import { CLAIM_RESULT, ORDER_ID, SAMPLE_ITEMS } from '../src/tests/search-results-fixture';

// FEAT-COM-01: Production Next.js route coverage on /search under playwright.config.ts.
// Uses synthetic session and API fixtures (no live API or authorization claims) to verify
// normal results, partial indicator, PII masking, no-results, validation, scope filters without
// duplicate requests, keyboard + actual Next.js route navigation, synthetic 503/403/500 recovery,
// and WCAG 2.1 A/AA Axe + no horizontal overflow at 1440x900 and 390x844.

const SAMPLE_ORDER: SourceOrder = {
  id: ORDER_ID,
  source_system: 'MANUAL',
  shipping_status: null,
  shipping_status_at: null,
  source_order_code: 'ORD-2026-001',
  warehouse_id: null,
  branch_id: null,
  recipient: {
    name: 'Nguyễn Văn A',
    phone: '090****567',
  },
  address: {
    canonical: null,
    line1: '***',
    province: 'TP. Hồ Chí Minh',
    district: 'Quận 1',
    ward: 'Phường Bến Nghé',
  },
  items: [{ line_no: 1, name: 'Áo sơ mi', sku: 'SKU-001', quantity: 1 }],
  parcels: [
    {
      sequence_no: 1,
      weight_gram: 500,
      length_cm: 20,
      width_cm: 15,
      height_cm: 10,
      declared_value_vnd: 250000,
    },
  ],
  expected_cod_vnd: 250000,
  fee_payer: 'SHOP',
  note: null,
  created_by: null,
  created_at: '2026-10-01T08:00:00.000Z',
  version: 1,
  pii_masked: true,
};

type SearchReply = { status: number; json: unknown };

function okSearch(query: string, items: SearchResultItem[]): SearchReply {
  return {
    status: 200,
    json: {
      success: true,
      data: {
        query,
        total: items.length,
        items: items.slice(0, 20),
      },
      meta: {
        correlation_id: 'corr-search-ok',
      },
    } satisfies SearchResponse,
  };
}

async function setupSearchPage(
  page: Page,
  onSearch: (url: URL) => SearchReply,
  options: { allowedStatuses?: number[]; canAccessRecon?: boolean; canAccessClaims?: boolean } = {}
) {
  const seen: URL[] = [];
  const problems: string[] = [];
  const allowedStatuses = options.allowedStatuses ?? [];

  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const isAllowedSearchStatus =
      msg.location().url.includes('/api/v1/search') &&
      allowedStatuses.some((status) => msg.text().includes(String(status)));
    if (!isAllowedSearchStatus) {
      problems.push(msg.text());
    }
  });

  await page.addInitScript(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.fixture`);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'search-user', full_name: 'Tài khoản thử nghiệm', role: 'OWNER' })
    );
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'search-shop', name: 'Cửa hàng thử nghiệm' })
    );
  });

  // Block external Google Fonts so offline/CI runs never stall or emit font errors.
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  await page.route('https://fonts.gstatic.com/**', (route) =>
    route.fulfill({ status: 204, body: '' })
  );

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, accept, idempotency-key',
      'access-control-expose-headers': 'x-correlation-id',
      'x-correlation-id': 'corr-search-fixture',
    };

    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers });
    }

    if (request.method() === 'GET' && url.pathname === '/api/v1/me') {
      return route.fulfill({
        status: 200,
        headers,
        json: { data: { id: 'search-user', role: 'OWNER', custom_role_id: 'search-role' } },
      });
    }

    if (request.method() === 'GET' && url.pathname === '/api/v1/roles') {
      return route.fulfill({
        status: 200,
        headers,
        json: {
          data: {
            roles: [
              {
                id: 'search-role',
                code: null,
                is_system: false,
                permissions: [
                  { code: 'order:view_create' },
                  ...(options.canAccessClaims ? [{ code: 'claim:verify_submit' }] : []),
                  ...(options.canAccessRecon === false
                    ? []
                    : [{ code: 'reconciliation:view_contract_rates' }]),
                ],
              },
            ],
          },
        },
      });
    }

    if (request.method() === 'GET' && url.pathname === '/api/v1/search') {
      seen.push(url);
      const reply = onSearch(url);
      return route.fulfill({
        status: reply.status,
        headers,
        json: reply.json,
      });
    }

    if (request.method() === 'GET' && url.pathname === `/api/v1/orders/${ORDER_ID}`) {
      return route.fulfill({
        status: 200,
        headers,
        json: { data: SAMPLE_ORDER, meta: { correlation_id: 'corr-order-ok' } },
      });
    }

    if (
      request.method() === 'GET' &&
      options.canAccessClaims &&
      url.pathname === `/api/v1/claims/${CLAIM_RESULT.id}/tracking-events`
    ) {
      return route.fulfill({
        headers,
        json: {
          data: {
            claim_id: CLAIM_RESULT.id,
            claim_status: 'SUBMITTED',
            carrier_reference: null,
            requested_amount: 150000,
            accepted_amount: 0,
            recovered_amount: 0,
            as_of: '2026-12-07T00:00:00Z',
            submitted_at: null,
            days_since_submission: null,
            last_response_at: null,
            days_since_last_response: null,
            accepted_unpaid: null,
            events: [],
            events_truncated: false,
          },
          meta: { correlation_id: 'corr-claim-tracking-ok' },
        },
      });
    }

    if (
      request.method() === 'GET' &&
      options.canAccessClaims &&
      ['/attachments', '/evidence'].some(
        (suffix) => url.pathname === `/api/v1/claims/${CLAIM_RESULT.id}${suffix}`
      )
    ) {
      return route.fulfill({
        status: 403,
        headers,
        json: {
          error: { code: 'FORBIDDEN', message: 'Fixture scoped refusal', retryable: false },
          meta: { correlation_id: 'corr-claim-forbidden' },
        },
      });
    }

    problems.push(`Unexpected API request: ${request.method()} ${url.pathname}`);
    return route.abort();
  });

  await page.goto(options.canAccessClaims === undefined ? '/search' : '/?view=claims');
  if (options.canAccessClaims === undefined) await expect(page).toHaveURL(/\/search$/);

  return { seen, problems };
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`claim lookup handoff at ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const mutations: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname.startsWith('/api/v1/claims/')
      ) {
        mutations.push(request.method());
      }
    });
    const { seen } = await setupSearchPage(
      page,
      (url) => okSearch(url.searchParams.get('q') || '', [CLAIM_RESULT]),
      { canAccessClaims: true }
    );
    await expect(page).toHaveURL(/\/search\?type=CASE$/);
    const search = page.getByTestId('search-input');
    await expect(search).toHaveValue('');
    await search.fill(CLAIM_RESULT.code);
    await search.press('Enter');
    await expect(page.getByTestId(`search-item-${CLAIM_RESULT.id}`)).toBeVisible();
    const query = seen.at(-1)?.searchParams;
    expect(query?.get('type')).toBe('CASE');
    expect(query?.get('q')).toBe(CLAIM_RESULT.code);
    await search.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/claims/cases/${CLAIM_RESULT.id}$`));
    await expect(
      page.getByRole('heading', { name: 'Khiếu nại', exact: true, level: 1 })
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Theo dõi với hãng' })).toBeVisible();
    await expect(page.getByTestId('claim-tracking-loaded')).toContainText('150.000');
    expect(mutations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`claim-lookup-${viewport.width}.png`) });
  });

  test(`shows carrier tickets but hides internal claim IDs at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const carrierTicket = '3f6f4c4e-eb4e-459b-8dde-18a031fe9d02';
    const noTicketId = '88888888-8888-4888-8888-888888888889';
    const claims: SearchResultItem[] = [
      {
        ...CLAIM_RESULT,
        code: carrierTicket,
        metadata: { ...CLAIM_RESULT.metadata, carrier_ticket: carrierTicket },
      },
      {
        ...CLAIM_RESULT,
        id: noTicketId,
        code: noTicketId,
        url: `/claims/cases/${noTicketId}`,
        metadata: { ...CLAIM_RESULT.metadata, carrier_ticket: null },
      },
    ];
    const { seen } = await setupSearchPage(
      page,
      (url) => okSearch(url.searchParams.get('q') || '', claims),
      { canAccessClaims: true }
    );
    const search = page.getByTestId('search-input');
    await search.fill(carrierTicket);
    await search.press('Enter');
    const withTicket = page.getByTestId(`search-item-${CLAIM_RESULT.id}`);
    const withoutTicket = page.getByTestId(`search-item-${noTicketId}`);
    await expect(withTicket).toBeVisible();
    await expect(withTicket).toContainText(`Mã khiếu nại của hãng: ${carrierTicket}`);
    await expect(withTicket).not.toContainText(CLAIM_RESULT.id);
    await expect(withoutTicket).toBeVisible();
    await expect(withoutTicket).toContainText('Mã khiếu nại của hãng: Chưa có');
    await expect(withoutTicket).not.toContainText(noTicketId);
    await expect(withoutTicket).not.toHaveAccessibleName(new RegExp(noTicketId));
    expect(seen.at(-1)?.searchParams.get('q')).toBe(carrierTicket);
  });
}

test('claim lookup handoff is denied without the resolved claim grant', async ({ page }) => {
  const { seen } = await setupSearchPage(
    page,
    (url) => okSearch(url.searchParams.get('q') || '', []),
    {
      canAccessClaims: false,
    }
  );
  await expect(page.getByText('Không có quyền quản lý khiếu nại', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tra cứu hồ sơ khiếu nại' })).toHaveCount(0);
  expect(seen).toEqual([]);
});

async function expectAccessibleAndNoOverflow(page: Page, maxWidth: number) {
  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(layout.scrollWidth).toBeLessThanOrEqual(maxWidth);
  expect(layout.scrollWidth - layout.clientWidth).toBeLessThanOrEqual(0);

  const results = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const summary = results.violations.flatMap((violation) =>
    violation.nodes.map(
      (node) => `${violation.id} ${node.target.join(', ')} ${node.failureSummary}`
    )
  );
  expect(summary, summary.join('\n')).toEqual([]);
}

async function captureSearchResults(page: Page, width: number) {
  const info = test.info();
  const name = `search-results-${width}`;
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
}

test('1440x900: normal results, scope filters without duplicate requests, PII masking, no overflow and full Axe AA', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { seen, problems } = await setupSearchPage(page, (url) => {
    const q = url.searchParams.get('q') || '';
    const type = url.searchParams.get('type') || 'ALL';
    if (type === 'CASE') return okSearch(q, [SAMPLE_ITEMS[3], CLAIM_RESULT]);
    if (type === 'ORDER') {
      return okSearch(q, [SAMPLE_ITEMS[0]]);
    }
    const additional = Array.from({ length: 15 }, (_, i) => {
      const id = `99999999-9999-4999-8999-${String(i + 1).padStart(12, '0')}`;
      return { ...SAMPLE_ITEMS[4], id, url: `/discrepancies/${id}` };
    });
    return okSearch(q, [...SAMPLE_ITEMS.slice(0, 4), CLAIM_RESULT, SAMPLE_ITEMS[4], ...additional]);
  });

  await expect(page.getByRole('heading', { name: 'Tìm kiếm', exact: true })).toBeVisible();
  await expect(page.getByText('FEAT-COM-01')).toHaveCount(0);
  await expect(page.getByTestId('search-empty-state')).toBeVisible();
  await expectAccessibleAndNoOverflow(page, 1440);

  const input = page.getByTestId('search-input');
  await input.fill('2026');
  await input.press('Enter');

  await expect(page.getByTestId('search-success-state')).toBeVisible();
  await expect(page.getByTestId('search-partial-state')).toContainText('Hiển thị 20/21 kết quả');
  await expect(page.getByTestId(`search-item-${ORDER_ID}`)).toContainText('090****567');
  await expect(page.getByText('0901234567')).toHaveCount(0);
  await expect(page.getByTestId(`search-item-${SAMPLE_ITEMS[1].id}`)).toBeVisible();
  await expect(page.getByTestId(`search-item-${SAMPLE_ITEMS[2].id}`)).toBeVisible();
  await expect(page.getByTestId(`search-item-${SAMPLE_ITEMS[3].id}`)).toBeVisible();
  await expect(page.getByTestId(`search-item-${SAMPLE_ITEMS[4].id}`)).toBeVisible();

  expect(seen).toHaveLength(1);
  expect(seen[0].pathname).toBe('/api/v1/search');
  expect(seen[0].searchParams.get('q')).toBe('2026');
  expect(seen[0].searchParams.get('type')).toBeNull();

  await expectAccessibleAndNoOverflow(page, 1440);
  const list = page.getByRole('listbox');
  for (const label of [
    'Tạo thủ công',
    'Đã đối soát',
    'Giao thất bại',
    'Đang liên hệ',
    'Lệch khối lượng',
    'Đã xác nhận',
    '15.000',
  ]) {
    await expect(list).toContainText(label);
  }
  await expect(list).not.toContainText(
    /DELIVERED|RECONCILED|DELIVERY_FAIL|CONTACTING|D1_WEIGHT|CONFIRMED/
  );
  await captureSearchResults(page, 1440);

  await page.getByTestId('type-filter-ORDER').click();
  await expect(page.getByTestId('type-filter-ORDER')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`search-item-${ORDER_ID}`)).toBeVisible();
  await expect(page.getByTestId(`search-item-${SAMPLE_ITEMS[1].id}`)).toHaveCount(0);

  // Confirm debounce does not fire a duplicate request after synchronous scope switch.
  await page.waitForTimeout(350);
  expect(seen).toHaveLength(2);
  expect(seen[1].searchParams.get('q')).toBe('2026');
  expect(seen[1].searchParams.get('type')).toBe('ORDER');

  await page.getByTestId('type-filter-ALL').click();
  await expect(page.getByTestId('type-filter-ALL')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`search-item-${SAMPLE_ITEMS[1].id}`)).toBeVisible();
  await page.waitForTimeout(350);
  expect(seen).toHaveLength(3);
  expect(seen[2].searchParams.get('type')).toBeNull();

  await page.getByTestId('type-filter-CASE').click();
  const claim = page.getByTestId(`search-item-${CLAIM_RESULT.id}`);
  await expect(claim).toContainText('Hồ sơ khiếu nại · Hư hỏng');
  await expect(claim).toContainText('Mã khiếu nại của hãng: GHN-2026-042');
  await expect(claim).toContainText('Hãng đang xem xét');

  expect(problems).toEqual([]);
});

test('1440x900: short-query validation, no-results state, recovery, no overflow and full Axe AA', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { seen, problems } = await setupSearchPage(page, (url) =>
    okSearch(url.searchParams.get('q') || '', [])
  );

  const input = page.getByTestId('search-input');
  await input.fill('a');
  await input.press('Enter');
  await expect(page.getByTestId('search-validation-error')).toBeVisible();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(seen).toHaveLength(0);
  await expectAccessibleAndNoOverflow(page, 1440);

  await input.fill('KHONG_TON_TAI_999');
  await input.press('Enter');
  await expect(page.getByTestId('search-no-results-state')).toBeVisible();
  await expect(page.getByTestId('search-no-results-state')).toContainText('KHONG_TON_TAI_999');
  expect(seen).toHaveLength(1);
  expect(seen[0].searchParams.get('q')).toBe('KHONG_TON_TAI_999');
  await expectAccessibleAndNoOverflow(page, 1440);

  await page.getByRole('button', { name: 'Xóa từ khóa', exact: true }).press('Enter');
  await expect(page.getByTestId('search-empty-state')).toBeVisible();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();

  expect(problems).toEqual([]);
});

test('1440x900: keyboard navigation, Tab focus order and actual Next.js route navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { problems } = await setupSearchPage(page, (url) =>
    okSearch(url.searchParams.get('q') || '', SAMPLE_ITEMS.slice(0, 3))
  );

  const input = page.getByTestId('search-input');
  await input.fill('2026');
  await input.press('Enter');
  await expect(page.getByTestId('search-results-list')).toBeVisible();

  const firstItem = page.getByTestId(`search-item-${ORDER_ID}`);
  const secondItem = page.getByTestId(`search-item-${SAMPLE_ITEMS[1].id}`);
  await expect(firstItem).toHaveAttribute('aria-selected', 'true');
  await expect(secondItem).toHaveAttribute('aria-selected', 'false');

  await input.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('search-clear-button')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Tìm kiếm', exact: true })).toBeFocused();

  await page.getByTestId('search-clear-button').press('Enter');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(page).toHaveURL(/\/search$/);
  await input.fill('2026');
  await input.press('Enter');
  await expect(firstItem).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(firstItem).toHaveAttribute('aria-selected', 'false');
  await expect(secondItem).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveAttribute('aria-activedescendant', `search-item-${SAMPLE_ITEMS[1].id}`);

  await page.keyboard.press('ArrowUp');
  await expect(firstItem).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveAttribute('aria-activedescendant', `search-item-${ORDER_ID}`);

  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/orders/${ORDER_ID}$`));
  await expect(page.getByTestId('source-order-detail')).toBeVisible();
  await expect(page.getByTestId('source-order-detail')).toContainText('ORD-2026-001');

  await page.goBack();
  await expect(page).toHaveURL(/\/search$/);
  await page
    .getByRole('navigation', { name: 'Đường dẫn trang' })
    .getByRole('link', { name: 'Ship Dễ' })
    .click();
  await expect(page).toHaveURL(/\/$/);

  expect(problems).toEqual([]);
});

test('1440x900: synthetic 503 API error retry and 403 forbidden scope recovery without duplicate request', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let failServerOnce = true;

  const { seen, problems } = await setupSearchPage(
    page,
    (url) => {
      const q = url.searchParams.get('q') || '';
      const type = url.searchParams.get('type') || 'ALL';
      if (type === 'BATCH') {
        return {
          status: 403,
          json: {
            error: {
              code: 'FORBIDDEN',
              message: 'Bạn không có quyền truy cập dữ liệu đối soát',
              retryable: false,
              next_action: 'Vui lòng liên hệ Chủ Shop để được cấp quyền',
            },
            meta: { correlation_id: 'corr-search-403' },
          },
        };
      }
      if (failServerOnce) {
        failServerOnce = false;
        return {
          status: 503,
          json: {
            error: {
              code: 'SERVICE_UNAVAILABLE',
              retryable: true,
              message: 'Dịch vụ tìm kiếm tạm thời gián đoạn. Vui lòng thử lại.',
            },
            meta: { correlation_id: 'corr-search-503' },
          },
        };
      }
      return okSearch(q, SAMPLE_ITEMS.slice(0, 2));
    },
    { allowedStatuses: [503, 403], canAccessRecon: false }
  );

  await page.getByTestId('search-input').fill('2026');
  await page.getByTestId('search-input').press('Enter');
  await expect(page.getByTestId('search-error-state')).toBeVisible();
  await expect(page.getByTestId('search-error-state')).toContainText('Chưa tải được kết quả');
  await expectAccessibleAndNoOverflow(page, 1440);

  await expect(page.getByText('corr-search-503')).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật').click();
  await expect(page.getByText('corr-search-503')).toBeVisible();
  await expect(
    page.getByText('Dịch vụ tìm kiếm tạm thời gián đoạn.', { exact: false })
  ).toHaveCount(0);
  await page.getByTestId('search-retry-button').click();
  await expect(page.getByTestId('search-success-state')).toBeVisible();
  await expect(page.getByTestId(`search-item-${ORDER_ID}`)).toBeVisible();

  await page.getByTestId('type-filter-BATCH').click();
  await expect(page.getByTestId('search-forbidden-state')).toBeVisible();
  await expect(page.getByTestId('search-forbidden-state')).toContainText(
    'Bạn chưa có quyền tra cứu'
  );
  await expectAccessibleAndNoOverflow(page, 1440);

  await page.getByTestId('forbidden-reset-filter-button').click();
  await expect(page.getByTestId('type-filter-ALL')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('search-success-state')).toBeVisible();
  await page.waitForTimeout(350);
  expect(seen).toHaveLength(4);
  expect(seen[3].searchParams.get('type')).toBeNull();

  expect(problems).toEqual([]);
});

test('390x844: mobile normal results, no-results, synthetic API error, no horizontal overflow and full Axe AA', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });

  const { problems } = await setupSearchPage(
    page,
    (url) => {
      const q = url.searchParams.get('q') || '';
      if (q === 'ERR_MOBILE') {
        return {
          status: 500,
          json: {
            error: {
              code: 'INTERNAL_SERVER_ERROR',
              retryable: true,
              message: 'Không thể tải kết quả tìm kiếm từ máy chủ. Vui lòng thử lại.',
            },
            meta: { correlation_id: 'corr-mobile-500' },
          },
        };
      }
      if (q === 'KHONG_CO_390') {
        return okSearch(q, []);
      }
      return okSearch(q, SAMPLE_ITEMS.slice(0, 2));
    },
    { allowedStatuses: [500] }
  );

  await expect(page.getByTestId('search-empty-state')).toBeVisible();
  await expect(page.getByText('↑ ↓ chọn kết quả', { exact: false })).toBeHidden();
  await expectAccessibleAndNoOverflow(page, 390);

  const input = page.getByTestId('search-input');
  await input.fill('2026');
  await input.press('Enter');
  await expect(page.getByTestId('search-success-state')).toBeVisible();
  await expectAccessibleAndNoOverflow(page, 390);
  const filters = page.locator('button[data-testid^="type-filter-"]');
  await expect(filters).toHaveCount(6);
  for (const filter of await filters.all()) {
    await expect(filter).toBeInViewport({ ratio: 1 });
  }
  for (const item of SAMPLE_ITEMS.slice(0, 2)) {
    const row = page.getByTestId(`search-item-${item.id}`);
    const title = row.getByTitle(`${item.type === 'ORDER' ? 'Đơn hàng' : 'Vận đơn'} ${item.code}`, {
      exact: true,
    });
    await expect(title).toBeInViewport({ ratio: 1 });
    const titleFits = await title.evaluate((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      const bounds = element.getBoundingClientRect();
      return Array.from(text.getClientRects()).every(
        (line) => line.left >= bounds.left - 1 && line.right <= bounds.right + 1
      );
    });
    expect(titleFits, item.title).toBe(true);
  }
  await captureSearchResults(page, 390);

  await input.fill('KHONG_CO_390');
  await input.press('Enter');
  await expect(page.getByTestId('search-no-results-state')).toBeVisible();
  await expectAccessibleAndNoOverflow(page, 390);

  await input.fill('ERR_MOBILE');
  await input.press('Enter');
  await expect(page.getByTestId('search-error-state')).toBeVisible();
  await expectAccessibleAndNoOverflow(page, 390);

  expect(problems).toEqual([]);
});
