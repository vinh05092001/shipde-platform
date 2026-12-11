import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { contractErrors } from './openapi-response';
import { accounts, isAccountOptions } from './shipment-create-fixtures';
import { draft, failure, ID, type Stub, USER, versions } from './shipment-draft-fixtures';

// FEAT-SHP-01 Slice B responsive proof on the real Next.js `/shipment-drafts/[id]` route and
// AppShell CSS at desktop (1440x900) and mobile (390x844). Every stubbed draft, version-history
// and update response is checked against `docs/product-spec/contracts/openapi.yaml` before it is
// served.
const ROUTE_PATH = `/shipment-drafts/${ID}`;
const SESSION_TOKEN =
  'e30.' + Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url') + '.shp01';
const SESSION_AUTH = `Bearer ${SESSION_TOKEN}`;
const OPERATOR_NAME = 'Nguyễn Thị Minh Thư';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const TIMEOUT = 'timeout' as const;

type Queued = Stub | typeof TIMEOUT;

interface Queues {
  gets?: Queued[];
  patches?: Queued[];
  lists?: Queued[];
  permissions?: string[];
}

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

test.use({ serviceWorkers: 'block' });

async function openDraftRoute(page: Page, baseURL: string, queues: Queues) {
  const origin = new URL(baseURL).origin;
  expect(new URL(origin).hostname).toBe('127.0.0.1');

  const gets: Queued[] = [...(queues.gets ?? [draft(3)])];
  const patches: Queued[] = [...(queues.patches ?? [])];
  const lists: Queued[] = [...(queues.lists ?? [versions(3)])];
  const permissions = queues.permissions ?? ['shipment:create_update'];
  const allowed: number[] = [];
  const problems: string[] = [];
  const sentPatches: unknown[] = [];
  const listQueries: string[] = [];
  let expectedTimeouts = 0;
  let consoleTimeouts = 0;

  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (text.startsWith('Failed to load resource')) {
      if (consoleTimeouts > 0 && text.includes('TIMED_OUT')) {
        consoleTimeouts--;
        return;
      }
      if (allowed.some((code) => text.includes(String(code)))) {
        return;
      }
    }
    problems.push(`console: ${text}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? '';
    if (expectedTimeouts > 0 && reason.includes('TIMED_OUT')) {
      expectedTimeouts--;
      return;
    }
    if (request.headers().rsc === '1' && reason.includes('ABORTED')) return;
    problems.push(`failed: ${request.method()} ${request.url()} (${reason})`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !allowed.includes(response.status())) {
      problems.push(`HTTP ${response.status()}: ${response.url()}`);
    }
  });

  await page.addInitScript(
    ({ token, userId, fullName }) => {
      if (sessionStorage.getItem('shp01_seeded')) return;
      sessionStorage.setItem('shp01_seeded', '1');
      localStorage.setItem('shipde_token', token);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: userId, role: 'OPS_CSKH', full_name: fullName })
      );
      localStorage.setItem(
        'shipde_merchant',
        JSON.stringify({ id: 'fixture-shop-shp01', name: 'Cửa hàng Thời Trang Minh Anh' })
      );
    },
    { token: SESSION_TOKEN, userId: USER, fullName: OPERATOR_NAME }
  );

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (!path.startsWith('/api/')) {
      if (url.origin === 'https://fonts.googleapis.com') {
        return route.fulfill({ contentType: 'text/css', body: '' });
      }
      if (url.origin === origin && path === '/favicon.ico') {
        return route.fulfill({ status: 204 });
      }
      if (
        url.origin === origin &&
        (path === ROUTE_PATH || path.startsWith('/_next/static/') || request.headers().rsc === '1')
      ) {
        return route.continue();
      }
      problems.push(`Unexpected ${request.method()} ${url.href}`);
      return route.abort();
    }

    const corsHeaders = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, PATCH, OPTIONS',
      'access-control-allow-headers': 'authorization, accept, content-type',
      'access-control-expose-headers': 'x-correlation-id',
    };
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: corsHeaders });
    }
    if (request.headers().authorization !== SESSION_AUTH) {
      problems.push(`Missing or wrong authorization on ${request.method()} ${path}`);
      return route.abort();
    }

    const serveContractChecked = async (operationId: string, next: Queued | undefined) => {
      if (next === TIMEOUT) {
        expectedTimeouts++;
        consoleTimeouts++;
        return route.abort('timedout');
      }
      const stub = next ?? failure(503, 'SERVICE_UNAVAILABLE');
      expect(contractErrors(operationId, stub.status, stub.json), operationId).toEqual([]);
      return route.fulfill({
        status: stub.status,
        headers: corsHeaders,
        json: stub.json,
      });
    };

    if (request.method() === 'GET' && path === '/api/v1/me') {
      return route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            id: USER,
            role: 'OPS_CSKH',
            full_name: OPERATOR_NAME,
            custom_role_id: 'role-shp01-ops',
          },
        },
      });
    }
    if (request.method() === 'GET' && path === '/api/v1/roles') {
      return route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            roles: [
              {
                id: 'role-shp01-ops',
                is_system: false,
                code: null,
                permissions: permissions.map((code) => ({ code })),
              },
            ],
          },
        },
      });
    }
    if (request.method() === 'GET' && isAccountOptions(url)) {
      const reply = accounts();
      return route.fulfill({
        status: reply.status,
        headers: corsHeaders,
        json: reply.json,
      });
    }
    if (request.method() === 'GET' && path === `/api/v1/shipment-drafts/${ID}/versions`) {
      listQueries.push(url.search);
      return serveContractChecked('listShipmentDraftVersions', lists.shift() ?? versions(3));
    }
    if (path === `/api/v1/shipment-drafts/${ID}`) {
      if (request.method() === 'GET') {
        return serveContractChecked('getShipmentDraft', gets.shift() ?? draft(3));
      }
      if (request.method() === 'PATCH') {
        sentPatches.push(request.postDataJSON());
        return serveContractChecked('updateShipmentDraft', patches.shift());
      }
    }

    problems.push(`Unexpected API ${request.method()} ${path}`);
    return route.abort();
  });

  await page.goto(ROUTE_PATH);
  return {
    allow: (...codes: number[]) => allowed.push(...codes),
    gets,
    lists,
    patches,
    sentPatches,
    listQueries,
    problems,
  };
}

async function auditAndCapture(
  page: Page,
  info: TestInfo,
  state: string,
  opts: { screenshot?: boolean } = {}
) {
  for (const surface of [page.locator('html'), page.getByRole('main')]) {
    expect(await surface.evaluate((el) => el.scrollWidth - el.clientWidth), state).toBe(0);
  }
  const shellContent = page.locator('#shell-content');
  if ((await shellContent.count()) > 0) {
    expect(await shellContent.evaluate((el) => el.scrollWidth - el.clientWidth), state).toBe(0);
  }
  if (opts.screenshot !== false) {
    const viewport = page.viewportSize()!;
    const name = `${state}-${viewport.width}x${viewport.height}`;
    const path = info.outputPath(`${name}.png`);
    await page.screenshot({ path, fullPage: true });
    await info.attach(name, { path, contentType: 'image/png' });
  }
  const result = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(WCAG_TAGS)
    .analyze();
  expect(
    result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
    state
  ).toEqual([]);
}

for (const viewport of VIEWPORTS) {
  test(`keyboard access, validation, versioned edit and 409 merge recovery at ${viewport.width}px`, async ({
    page,
    baseURL,
  }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const ctx = await openDraftRoute(page, baseURL!, {
      gets: [
        draft(3, { note: 'Kiểm hàng đồng kiểm theo quy định shop' }),
        draft(4, { note: 'Giao giờ hành chính, gọi trước 15 phút' }),
      ],
      patches: [
        failure(409, 'VERSION_CONFLICT', { current_version: 4 }),
        draft(5, {
          cod_vnd: 275000,
          fee_payer: 'SHOP',
          note: 'Giao giờ hành chính, gọi trước 15 phút',
        }),
      ],
      lists: [versions(3), versions(4), versions(5)],
    });
    ctx.allow(409);

    await expect(page.getByTestId('account-menu-trigger')).toContainText('Menu tài khoản');
    await expect(page.getByRole('heading', { name: 'Chi tiết vận đơn' })).toBeVisible();
    await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 3');
    await expect(page.getByTestId('draft-versions')).toContainText('3 (hiện tại)');
    await expect(page.getByLabel('Tài khoản hãng vận chuyển')).toBeVisible();
    await auditAndCapture(page, info, 'draft-editor');

    const weight = page.getByLabel('Khối lượng (gram)');
    const feePayer = page.getByLabel('Người trả phí');
    const lengthCm = page.getByLabel('Dài (cm)');
    const widthCm = page.getByLabel('Rộng (cm)');
    const heightCm = page.getByLabel('Cao (cm)');
    const declaredVnd = page.getByLabel('Giá trị khai báo (VND)');
    const codVnd = page.getByLabel('Tiền thu hộ COD (VND)');
    const note = page.getByLabel('Ghi chú cho hãng');
    const saveButton = page.getByRole('button', { name: 'Lưu phiên bản mới' });

    // Skip link reaches #shell-content, then Tab traverses every draft control in order.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    const skipLink = page.getByRole('link', { name: 'Đến nội dung chính' });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press('Enter');
    for (const control of [
      page.getByRole('link', { name: 'Xem đơn gốc' }),
      weight,
      feePayer,
      lengthCm,
      widthCm,
      heightCm,
      declaredVnd,
      codVnd,
      note,
      saveButton,
    ]) {
      await page.keyboard.press('Tab');
      await expect(control).toBeFocused();
    }

    // Partial dimensions fail client validation before any PATCH leaves.
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+Tab');
    await expect(lengthCm).toBeFocused();
    await page.keyboard.insertText('20');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('draft-problems')).toContainText(
      'Nhập đủ dài, rộng và cao, hoặc để trống cả ba'
    );
    expect(ctx.sentPatches).toEqual([]);
    await auditAndCapture(page, info, 'draft-validation', { screenshot: false });

    if (viewport.width === 390) {
      const history = page.getByRole('region', { name: 'Lịch sử phiên bản bản nháp' });
      await history.focus();
      await expect(history).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => history.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    }

    // Clear the partial dimension, change payer and COD, and keep note untouched so 409 merge
    // adopts version 4's note without overwriting it.
    await lengthCm.fill('');
    await feePayer.focus();
    await feePayer.selectOption('SHOP');
    await codVnd.focus();
    await codVnd.fill('275000');
    await expect(
      page.getByText('Lưu xong thay đổi của bản nháp trước khi gửi tạo vận đơn.')
    ).toBeVisible();

    await saveButton.focus();
    await expect(saveButton).toBeFocused();
    await page.keyboard.press('Enter');

    const conflict = page.getByTestId('draft-conflict');
    await expect(conflict).toContainText('phiên bản 4');
    await expect(codVnd).toHaveValue('275000');
    await expect(feePayer).toHaveValue('SHOP');
    await expect(page.getByText('backend diagnostic')).toHaveCount(0);
    await auditAndCapture(page, info, 'draft-conflict');

    const reloadLatest = conflict.getByRole('button', { name: 'Tải phiên bản mới nhất' });
    await reloadLatest.focus();
    await expect(reloadLatest).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('draft-reloaded')).toContainText('Đã tải phiên bản 4');
    await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 4');
    await expect(page.getByTestId('draft-versions')).toContainText('4 (hiện tại)');
    await expect(codVnd).toHaveValue('275000');
    await expect(feePayer).toHaveValue('SHOP');
    await expect(note).toHaveValue('Giao giờ hành chính, gọi trước 15 phút');

    await saveButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 5.');
    await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
    await expect(page.getByTestId('draft-versions')).toContainText('5 (hiện tại)');
    expect(ctx.sentPatches).toEqual([
      { version: 3, cod_vnd: 275000, fee_payer: 'SHOP' },
      { version: 4, cod_vnd: 275000, fee_payer: 'SHOP' },
    ]);
    await auditAndCapture(page, info, 'draft-saved');
    expect(ctx.problems).toEqual([]);
  });

  test(`unknown save freezes across reload, retries identically, discards cleanly and pages history at ${viewport.width}px`, async ({
    page,
    baseURL,
  }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const ctx = await openDraftRoute(page, baseURL!, {
      gets: [draft(3), draft(3), draft(22, { cod_vnd: 310000 })],
      patches: [TIMEOUT, failure(503, 'SERVICE_UNAVAILABLE')],
      lists: [versions(3), versions(3), versions(22, 22, 1), versions(22, 22, 2)],
    });
    ctx.allow(503);

    await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 3');
    await expect(page.getByTestId('draft-versions')).toContainText('3 (hiện tại)');
    await expect(page.getByLabel('Tài khoản hãng vận chuyển')).toBeVisible();

    const weight = page.getByLabel('Khối lượng (gram)');
    const note = page.getByLabel('Ghi chú cho hãng');
    const saveButton = page.getByRole('button', { name: 'Lưu phiên bản mới' });

    await weight.fill('650');
    await note.fill('Hàng dễ vỡ — xếp nhẹ tay');
    await saveButton.click();

    const uncertain = page.getByTestId('draft-uncertain');
    await expect(uncertain).toBeVisible();
    await expect(weight).toHaveAttribute('readonly', '');
    await expect(page.getByLabel('Người trả phí')).toBeDisabled();
    await expect(saveButton).toHaveCount(0);
    await auditAndCapture(page, info, 'draft-uncertain');

    // Reloading the tab restores the frozen PATCH from sessionStorage until settled or discarded.
    await page.reload();
    await expect(page.getByTestId('draft-uncertain')).toBeVisible();
    await expect(page.getByTestId('draft-versions')).toContainText('3 (hiện tại)');
    await expect(page.getByLabel('Tài khoản hãng vận chuyển')).toBeVisible();
    await expect(weight).toHaveValue('650');
    await expect(note).toHaveValue('Hàng dễ vỡ — xếp nhẹ tay');
    await expect(weight).toHaveAttribute('readonly', '');

    const retryButton = uncertain.getByRole('button', { name: 'Thử lưu lại' });
    await retryButton.focus();
    await expect(retryButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(uncertain).toContainText('corr-503');
    expect(ctx.sentPatches).toEqual([
      { version: 3, weight_gram: 650, note: 'Hàng dễ vỡ — xếp nhẹ tay' },
      { version: 3, weight_gram: 650, note: 'Hàng dễ vỡ — xếp nhẹ tay' },
    ]);

    const discardButton = uncertain.getByRole('button', { name: 'Bỏ lần lưu này' });
    await discardButton.focus();
    await expect(discardButton).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 22');
    await expect(page.getByTestId('draft-versions')).toContainText('22 (hiện tại)');
    await expect(uncertain).toHaveCount(0);
    await expect(page.getByLabel('Tiền thu hộ COD (VND)')).toHaveValue('310000');
    await expect(weight).not.toHaveAttribute('readonly', '');
    await expect(saveButton).toBeEnabled();

    const olderPage = page.getByRole('button', { name: 'Cũ hơn' });
    await expect(page.getByText('Trang 1/2')).toBeVisible();
    await olderPage.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Trang 2/2')).toBeVisible();
    expect(ctx.listQueries).toEqual([
      '?page=1&page_size=20',
      '?page=1&page_size=20',
      '?page=1&page_size=20',
      '?page=2&page_size=20',
    ]);
    await auditAndCapture(page, info, 'draft-recovered-history', { screenshot: false });
    expect(ctx.problems).toEqual([]);
  });
}

test('403 read denial hides editor controls and 401 expiry signs out cleanly', async ({
  page,
  baseURL,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ctx = await openDraftRoute(page, baseURL!, {
    gets: [
      failure(403, 'PERMISSION_DENIED'),
      failure(401, 'SESSION_INVALID', { next_action: 'LOGIN' }),
    ],
  });
  ctx.allow(403, 401);

  const loadError = page.getByTestId('draft-load-error');
  await expect(loadError).toContainText('Bạn không có quyền xem hoặc sửa bản nháp vận đơn (403).');
  await expect(loadError).toContainText('corr-403');
  await expect(loadError.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('draft-section')).toHaveCount(0);
  await expect(page.getByText('backend diagnostic')).toHaveCount(0);
  await auditAndCapture(page, info, 'draft-forbidden', { screenshot: false });

  await page.reload();
  const signedOut = page.getByTestId('draft-signed-out');
  await expect(signedOut).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(signedOut.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await auditAndCapture(page, info, 'draft-signed-out', { screenshot: false });
  expect(ctx.problems).toEqual([]);
});
