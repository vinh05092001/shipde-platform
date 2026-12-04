import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  buildBundle,
  counts,
  failure,
  matched,
  openPage,
  SERVER_TEXT,
  TOKEN,
  type Harness,
} from './waybill-matching-harness';

// FEAT-MAT-01 Slice B (AC-MAT-01-12…15, D14–D18). Stubbed transport: proves how the per-statement
// match screen uses the A2 contract. Every action waits for the previous answer to render.
let script: string;
test.beforeAll(async () => {
  script = await buildBundle();
});

let h: Harness;
test.beforeEach(() => {
  h = { answers: [], posts: 0, problems: [] };
});
test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const runButton = (page: Page) => page.getByTestId('match-run');

test('AC-MAT-01-12: nothing is sent on open; one click runs once, then shows the counts', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const fresh = matched(201);
  h.answers = [
    async (route) => {
      await held;
      await route.fulfill({
        status: fresh.status,
        contentType: 'application/json',
        body: JSON.stringify(fresh.json),
      });
    },
  ];
  await openPage(page, script, h);
  await expect(runButton(page)).toHaveText('Khớp vận đơn');
  expect(h.posts).toBe(0);

  await runButton(page).click();
  await expect(page.getByTestId('match-pending')).toBeVisible();
  // The only button is disabled while the answer is held, so a second click cannot send.
  await expect(runButton(page)).toBeDisabled();
  await expect(runButton(page)).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => h.posts).toBe(1);
  release();
  const result = page.getByTestId('match-result');
  await expect(result).toContainText('Đã khớp vận đơn cho bảng kê');
  expect(h.posts).toBe(1);
  await expect(page.getByTestId('match-when')).toContainText('Vừa khớp 5 dòng');
  await expect(page.getByTestId('match-count-LINES')).toContainText('5');
  await expect(page.getByTestId('match-count-MATCHED')).toContainText('3');
  await expect(page.getByTestId('match-count-NO_MATCH')).toContainText('1');
  await expect(page.getByTestId('match-count-AMBIGUOUS')).toContainText('1');
  await expect(page.getByTestId('match-review')).toContainText('2 dòng');
  await expect(page.getByTestId('match-none')).toHaveCount(0);
  await expect(result).toContainText('Mã tra cứu: corr-201');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-MAT-01-12: an already matched statement shows the stored result, all matched', async ({
  page,
}) => {
  h.answers = [matched(200, counts(4))];
  await openPage(page, script, h);
  await runButton(page).click();
  await expect(page.getByTestId('match-result')).toContainText('Bảng kê đã được khớp trước đó');
  await expect(page.getByTestId('match-when')).toContainText('hệ thống không khớp lại');
  await expect(page.getByTestId('match-review')).toHaveCount(0);
  await expect(page.getByTestId('match-none')).toHaveCount(0);
  expect(h.posts).toBe(1);
});

test('AC-MAT-01-12: no line matched says so', async ({ page }) => {
  h.answers = [matched(201, counts(0, 2, 0))];
  await openPage(page, script, h);
  await runButton(page).click();
  await expect(page.getByTestId('match-none')).toBeVisible();
  await expect(page.getByTestId('match-review')).toContainText('2 dòng');
});

test('AC-MAT-01-13: no answer, a 5xx or an off-contract body is unknown; retry shows the stored counts', async ({
  page,
}) => {
  h.answers = [
    'drop',
    failure(500, 'INTERNAL_ERROR'),
    { ...matched(201, counts(3, 1, 1), { line_count: 9 }), offContract: true },
    { ...matched(202), offContract: true },
    matched(200),
  ];
  await openPage(page, script, h);
  await runButton(page).click();
  const unknown = page.getByTestId('match-error-unknown');
  await expect(unknown).toContainText('Việc khớp có thể đã chạy');
  await expect(runButton(page)).toHaveText('Thử lại');
  expect(h.posts).toBe(1);

  await runButton(page).click();
  await expect(unknown).toContainText('Mã tra cứu: corr-500');
  expect(h.posts).toBe(2);
  await runButton(page).click();
  await expect(unknown).toContainText('Mã tra cứu: corr-201');
  await expect(page.getByTestId('match-result')).toHaveCount(0);
  expect(h.posts).toBe(3);
  await runButton(page).click();
  await expect(unknown).toContainText('Mã tra cứu: corr-202');
  expect(h.posts).toBe(4);
  await runButton(page).click();
  await expect(page.getByTestId('match-result')).toContainText('Bảng kê đã được khớp trước đó');
  expect(h.posts).toBe(5);
});

test('AC-MAT-01-14: 403 is a dedicated forbidden state', async ({ page }) => {
  h.answers = [failure(403, 'FORBIDDEN')];
  await openPage(page, script, h);
  await runButton(page).click();
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toContainText('Không có kết quả nào được lưu');
  await expect(forbidden).toContainText('corr-403');
  await expect(runButton(page)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

for (const [status, code, kind, text, retry] of [
  [404, 'RESOURCE_NOT_FOUND', 'not_found', 'Không tìm thấy bảng kê này', false],
  [409, 'IMPORT_NOT_STAGED', 'not_staged', 'Bảng kê đang bị chặn', false],
  [409, 'CONFLICT', 'busy', 'đang được khớp ở một phiên khác', true],
] as const) {
  test(`AC-MAT-01-14: ${status} ${code} shows its own state`, async ({ page }) => {
    h.answers = [failure(status, code), matched(200)];
    await openPage(page, script, h);
    await runButton(page).click();
    const alert = page.getByTestId(`match-error-${kind}`);
    await expect(alert).toContainText(text);
    await expect(alert).toContainText(`corr-${status}`);
    if (!retry) return void (await expect(runButton(page)).toHaveCount(0));
    await runButton(page).click();
    await expect(page.getByTestId('match-result')).toBeVisible();
    expect(h.posts).toBe(2);
  });
}

test('AC-MAT-01-15: a 401 for the stored session signs out', async ({ page }) => {
  h.answers = [failure(401, 'SESSION_INVALID')];
  await openPage(page, script, h);
  await runButton(page).click();
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-MAT-01-15: a 401 for a session another tab replaced keeps the newer sign-in', async ({
  page,
}) => {
  h.answers = [failure(401, 'SESSION_INVALID')];
  await openPage(page, script, h);
  await expect(runButton(page)).toBeVisible();
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-session'));
  await runButton(page).click();
  await expect(page.getByTestId('match-error-expired')).toContainText('Tải lại trang');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-session');
  expect(TOKEN).not.toBe('newer-session');
});
