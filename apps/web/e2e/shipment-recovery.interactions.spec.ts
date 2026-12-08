import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import {
  buildRecoveryBundle,
  failure,
  noOption,
  ORIGIN,
  PLAN_PATH,
  reply,
  SERVER_TEXT,
  stubRecoveryPage,
  withOption,
  type Handler,
  type RecoveryHarness,
} from './shipment-recovery-fixtures';

// FEAT-AVL-02 Slice B (AC-AVL-02-08). Stubbed transport only: these tests prove how the recovery
// panel uses the A1 contract. Tenant scope and RBAC are covered by the A1 API Supertests.
let script: string;
test.beforeAll(async () => {
  script = await buildRecoveryBundle();
});

let h: RecoveryHarness;
test.beforeEach(async ({ page }) => {
  h = await stubRecoveryPage(page, script);
});

test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const ok =
  (body: unknown): Handler =>
  (route) =>
    reply(route, 200, body);
const fail = (status: number): Handler => {
  h.allowed.push(status);
  return (route) => reply(route, status, failure(status));
};
const hold = () => {
  let release!: (respond: Handler) => void;
  const answer = new Promise<Handler>((done) => (release = done));
  return {
    handler: (async (route) => (await answer)(route)) as Handler,
    release: (respond: Handler) => release(respond),
  };
};
const render = async (page: Page, view: 'renderRoute' | 'renderHosted' = 'renderRoute') => {
  await page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), view);
  await expect(
    page.getByRole('heading', { name: 'Vì sao chưa có lựa chọn vận chuyển' })
  ).toBeVisible();
};
const panel = (page: Page) => page.getByTestId('recovery-panel');
const action = (page: Page, name: string) => page.getByTestId(`recovery-action-${name}`);

test('explains each reason in Vietnamese and re-checks by keyboard without re-entry', async ({
  page,
}) => {
  const second = hold();
  h.answers = [ok(noOption()), second.handler];
  await render(page);
  await expect(page.getByTestId('recovery-summary')).toHaveText(
    'Chưa có lựa chọn vận chuyển cho bản nháp này'
  );
  await expect(page.getByTestId('recovery-issues')).toContainText('Kho gửi hàng: chưa có');
  await expect(page.getByTestId('recovery-issues')).toContainText('Phường/xã người nhận: chưa có');
  const rows = page.getByTestId('recovery-accounts').getByRole('row');
  await expect(rows.nth(1)).toContainText('GHN');
  await expect(rows.nth(1)).toContainText('Hãng đang gián đoạn');
  await expect(rows.nth(1)).toContainText('sự cố tạm thời');
  await expect(rows.nth(2)).toContainText('Cần kết nối lại tài khoản');
  await expect(rows.nth(3)).toContainText('Chỉ tạo được trên cổng hãng');
  await expect(rows.nth(3)).toContainText('gửi thủ công qua cổng hãng');
  // An outage is never presented as an unsupported route (BR-AVL-02).
  await expect(panel(page).getByText(/không hỗ trợ/i)).toHaveCount(0);
  await expect(page.getByTestId('recovery-draft-kept')).toContainText('phiên bản 2');
  await expect(page.getByTestId('recovery-guide-EDIT_INPUT')).toContainText('được giữ nguyên');
  await expect(page.getByTestId('recovery-guide-MANUAL_CARRIER')).toContainText(
    'cổng của hãng (GHN, GHTK, Viettel Post)'
  );
  await expect(panel(page)).toContainText('corr-plan');
  await expect(panel(page)).toContainText('kiểm chứng ngày 28/11/2026');
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="recovery-panel"]').analyze()).violations
  ).toEqual([]);

  await action(page, 'RETRY').focus();
  await page.keyboard.press('Enter');
  await expect(action(page, 'RETRY')).toBeDisabled();
  await expect(action(page, 'RETRY')).toHaveText('Đang kiểm tra lại…');
  await page.keyboard.press('Enter');
  await action(page, 'RETRY').click({ force: true });
  expect(h.reads).toBe(2);
  second.release(ok(withOption()));
  await expect(page.getByTestId('recovery-summary')).toHaveText(
    'Có hãng kiểm tra được tuyến cho bản nháp này'
  );
  await expect(page.getByTestId('recovery-guide-CHECK_OPTIONS')).toBeVisible();
  await expect(action(page, 'KEEP_DRAFT')).toHaveCount(0);
  await page.getByTestId('recovery-recheck').press('Enter');
  await expect.poll(() => h.reads).toBe(3);
  await expect(page.getByTestId('recovery-recheck')).toBeEnabled();
});

test('each link leads to its real screen', async ({ page }) => {
  const targets: [string, string, unknown][] = [
    ['FIX_CONNECTION', '/settings/carriers', noOption()],
    ['KEEP_DRAFT', '/?view=shipments', noOption()],
    [
      'CONNECT_CARRIER',
      '/settings/carriers',
      noOption({
        actions: ['CONNECT_CARRIER', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
        input_issues: [],
        accounts: [],
      }),
    ],
  ];
  for (const [name, path, body] of targets) {
    h.answers = [ok(body)];
    await page.goto(`${ORIGIN}/`);
    await page.addScriptTag({ content: script });
    await render(page);
    if (name === 'CONNECT_CARRIER')
      await expect(page.getByTestId('recovery-no-carrier')).toContainText('Chưa kết nối hãng');
    await action(page, name).click();
    await expect(page).toHaveURL(`${ORIGIN}${path}`);
  }
});

test('a host screen takes over editing and keeping the draft', async ({ page }) => {
  h.answers = [ok(noOption())];
  await render(page, 'renderHosted');
  await action(page, 'EDIT_INPUT').click();
  await action(page, 'KEEP_DRAFT').press('Enter');
  expect(
    await page.evaluate(() => (window as unknown as { hostCalls: string[] }).hostCalls)
  ).toEqual(['EDIT_INPUT', 'KEEP_DRAFT']);
  // No screen on main can run the CAR-09 manual checklist yet: an instruction, never a link (D9.2).
  await expect(action(page, 'MANUAL_CARRIER')).toHaveCount(0);
  await expect(page.getByTestId('recovery-guide-MANUAL_CARRIER')).toContainText(
    'GHN, GHTK, Viettel Post'
  );
  expect(h.reads).toBe(1);
});

test('a reader without write scope is told who can fix the input', async ({ page }) => {
  h.answers = [
    ok(
      noOption({
        editable: false,
        actions: ['RETRY', 'FIX_CONNECTION', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
      })
    ),
  ];
  await render(page);
  await expect(page.getByTestId('recovery-read-only')).toBeVisible();
  await expect(page.getByTestId('recovery-guide-EDIT_INPUT')).toHaveCount(0);
});

test('lost, failed and off-contract answers show the lookup code and retry', async ({ page }) => {
  h.answers = [
    fail(503),
    ok(noOption({ recipient_ward: 'Phường Bến Nghé' })),
    (route) => route.abort('connectionreset'),
    ok(noOption()),
  ];
  await render(page);
  const problem = page.getByTestId('recovery-unavailable');
  for (const lookup of ['corr-503', 'corr-plan', /web-[0-9a-f]{32}/]) {
    await expect(problem).toContainText(lookup);
    await expect(problem).toContainText('Bản nháp không thay đổi');
    await problem.getByRole('button', { name: 'Thử lại' }).click();
  }
  await expect(page.getByTestId('recovery-plan')).toBeVisible();
  await expect(page.getByText('Phường Bến Nghé')).toHaveCount(0);
  expect(h.reads).toBe(4);
});

test('loading shows the request lookup code that a lost answer then reports', async ({ page }) => {
  const first = hold();
  h.answers = [first.handler];
  await render(page);
  const loading = page.getByTestId('recovery-loading');
  await expect(loading).toContainText(/Mã tra cứu: web-[0-9a-f]{32}/);
  const code = (await loading.locator('.font-mono').textContent()) ?? '';
  first.release((route) => route.abort('connectionreset'));
  await expect(page.getByTestId('recovery-unavailable')).toContainText(code);
});

test('a 403 shows the header lookup code as soon as it locks, before the body', async ({
  page,
}) => {
  // The status line and headers arrive; the body never does.
  await page.evaluate((path) => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) =>
      String(input).endsWith(path)
        ? Promise.resolve(
            new Response(new ReadableStream({ start() {} }), {
              status: 403,
              headers: { 'x-correlation-id': 'hdr-403' },
            })
          )
        : real(input, init);
  }, PLAN_PATH);
  await render(page);
  const forbidden = page.getByTestId('recovery-forbidden');
  await expect(forbidden).toContainText('shipment:create_update');
  await expect(forbidden).toContainText('Mã tra cứu: hdr-403');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
});

test('403 locks the panel and 404 is its own state', async ({ page }) => {
  h.answers = [fail(403)];
  await render(page);
  const forbidden = page.getByTestId('recovery-forbidden');
  await expect(forbidden).toContainText('shipment:create_update');
  await expect(forbidden).toContainText('corr-403');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  h.answers = [fail(404)];
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
  await render(page);
  await expect(page.getByTestId('recovery-not_found')).toContainText('corr-404');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  expect(h.reads).toBe(2);
});

test('401 signs out the current session', async ({ page }) => {
  const pending = hold();
  h.answers = [pending.handler];
  await render(page);
  pending.release(fail(401));
  await expect(page.getByTestId('recovery-signed-out')).toContainText(
    'Bản nháp vẫn được giữ nguyên'
  );
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await page.getByRole('link', { name: 'Đăng nhập' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
});

test("a stale tab's 401 never wipes a newer sign-in", async ({ page }) => {
  const late = hold();
  h.answers = [late.handler];
  await page.evaluate(() => (window as unknown as { renderRoute: () => void }).renderRoute());
  await expect.poll(() => h.reads).toBe(1);
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer'));
  late.release(fail(401));
  const expired = page.getByTestId('recovery-expired');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expired.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer');
});
