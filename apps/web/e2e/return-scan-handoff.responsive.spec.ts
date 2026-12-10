import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const linkName = 'Quét hàng hoàn';
const waybill = 'GHN' + '1'.repeat(125);
test.use({ serviceWorkers: 'block' });

async function openReturns(page: Page, permissions: string[]) {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  // The display role stays the same in both cases. Only the server role grants differ.
  await page.addInitScript(() => {
    localStorage.setItem('shipde_token', 'fixture-return-handoff');
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'operator', role: 'WAREHOUSE', full_name: 'Thủ kho' })
    );
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'fixture-shop' }));
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, idempotency-key',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (
      req.method() === 'POST' &&
      url.pathname === '/api/v1/returns/scans' &&
      req.headers().authorization === 'Bearer fixture-return-handoff' &&
      permissions.includes('shipment:receive_return')
    ) {
      const scan = req.postDataJSON();
      expect(scan.waybill).toBe(waybill);
      return route.fulfill({
        status: 201,
        headers,
        json: {
          data: {
            id: '11111111-2222-4333-8444-555555555555',
            shipment_id: '22222222-3333-4444-8555-666666666666',
            order_id: '33333333-4444-4555-8666-777777777777',
            received_by: '44444444-5555-4666-8777-888888888888',
            waybill,
            carrier_code: 'GHN',
            status: 'SCANNED',
            received_at: '2026-12-05T10:00:00Z',
            device_scanned_at: scan.device_scanned_at,
          },
          meta: { correlation_id: 'scan-ref' },
        },
      });
    }
    if (req.method() === 'GET' && req.headers().authorization === 'Bearer fixture-return-handoff') {
      if (url.pathname === '/api/v1/me') {
        return route.fulfill({
          headers,
          json: { data: { role: 'WAREHOUSE', custom_role_id: 'fixture-role' } },
        });
      }
      if (url.pathname === '/api/v1/roles') {
        const role = {
          id: 'fixture-role',
          is_system: false,
          code: null,
          permissions: permissions.map((code) => ({ code })),
        };
        return route.fulfill({ headers, json: { data: { roles: [role] } } });
      }
      if (
        url.pathname === '/api/v1/attachments' &&
        url.searchParams.get('entity_type') === 'RETURN'
      ) {
        const meta = {
          correlation_id: 'handoff',
          total: 0,
          page: 1,
          page_size: Number(url.searchParams.get('page_size')),
        };
        return route.fulfill({ headers, json: { success: true, data: [], meta } });
      }
    }
    problems.push(`Unexpected ${req.method()} ${url.pathname}`);
    return route.abort();
  });
  await page.goto('/?view=returns');
  await expect(page.getByTestId('evidence-list-empty')).toBeVisible();
  const evidenceFilter = page.getByTestId('evidence-filter-input');
  await evidenceFilter.fill('RET-123');
  await expect(page.getByTestId('issue-panel')).toBeHidden();
  await page.getByRole('button', { name: 'Hoàn thiếu hoặc hỏng' }).click();
  await expect(page.getByTestId('issue-panel')).toBeVisible();
  await expect(page.getByTestId('evidence-list-empty')).toBeHidden();
  await page.getByRole('button', { name: 'Thêm bằng chứng' }).click();
  await expect(page.getByTestId('evidence-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Bằng chứng đã lưu' }).click();
  await expect(page.getByTestId('evidence-list-empty')).toBeVisible();
  await expect(evidenceFilter).toHaveValue('RET-123');
  await evidenceFilter.fill('');
  await expect(page.getByRole('heading', { name: 'Lịch Sử Nhận Hàng Hoàn Gần Đây' })).toHaveCount(
    0
  );
  await expect(page.getByRole('button', { name: 'Xác Nhận Nhập Kiện Vào Kho' })).toHaveCount(0);
  return problems;
}

async function captureRoute(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
  expect
    .soft(await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth), name)
    .toBe(0);
  const { violations } = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .analyze();
  expect
    .soft(
      violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
      name
    )
    .toEqual([]);
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`Returns hands off to the real scan route by keyboard at ${viewport.width}px`, async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const problems = await openReturns(page, ['shipment:receive_return']);
    // The shell nav also lists "Quét hàng hoàn"; this spec covers the Returns page handoff.
    const link = page.locator('#shell-content').getByRole('link', { name: linkName });
    await expect(link).toHaveAttribute('href', '/returns/scan');
    const primaryColor = await link.evaluate((el) => getComputedStyle(el).backgroundColor);
    await expect(page.getByTestId('evidence-filter-submit')).not.toHaveCSS(
      'background-color',
      primaryColor
    );
    const tasks = page.getByRole('group', { name: 'Công việc nhập hoàn' });
    const topEdges = await tasks
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
    expect(new Set(topEdges).size).toBe(1);
    await captureRoute(page, info, 'dashboard-returns');
    for (
      let tabs = 0;
      tabs < 60 && !(await link.evaluate((el) => el === document.activeElement));
      tabs++
    ) {
      await page.keyboard.press('Tab');
    }
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/returns\/scan$/);
    const scanInput = page.getByLabel('Mã vận đơn hoàn');
    await expect(scanInput).toBeEditable();
    await expect(scanInput).toBeFocused();
    if (viewport.width === 390) {
      const scan = await scanInput.boundingBox();
      const submit = await page.getByRole('button', { name: 'Xác nhận nhập hoàn' }).boundingBox();
      if (!scan || !submit) throw new Error('The scan field and submit button must be visible');
      expect(scan.height).toBeGreaterThanOrEqual(56);
      expect(submit.y).toBeGreaterThanOrEqual(scan.y + scan.height);
    }
    await expect(
      page.getByRole('heading', { name: 'Phiếu đã quét trong phiên (0)' })
    ).toBeVisible();
    await captureRoute(page, info, 'return-scan');
    await scanInput.fill(waybill);
    await scanInput.press('Enter');
    const row = page.getByRole('row', { name: new RegExp(waybill) });
    await expect(row).toBeVisible();
    await expect(row).toHaveCSS('display', viewport.width === 390 ? 'grid' : 'table-row');
    await expect(row).toContainText('05/12/2026');
    const counts = page.getByRole('group', { name: 'Kết quả quét trong phiên' });
    const received = counts.getByRole('button', { name: 'Phiếu đã nhận 1', exact: true });
    await expect(received).toHaveAttribute('data-tone', 'ok');
    await expect(
      counts.getByRole('button', { name: 'Lượt quét lỗi 0', exact: true })
    ).toHaveAttribute('data-tone', 'neutral');
    expect(
      await received.evaluate((button) => {
        const bar = getComputedStyle(button, '::before');
        return parseFloat(bar.height) > parseFloat(bar.width);
      })
    ).toBe(true);
    await expect(scanInput).toBeFocused();
    await captureRoute(page, info, 'received-parcel');
    expect(problems).toEqual([]);
  });
}

test('an evidence manager without receive permission retains the evidence panel only', async ({
  page,
}) => {
  const problems = await openReturns(page, ['iam:shop_config']);
  await expect(page.getByRole('link', { name: linkName })).toHaveCount(0);
  expect(problems).toEqual([]);
});
