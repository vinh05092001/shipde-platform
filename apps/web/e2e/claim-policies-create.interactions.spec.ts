import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import type { ClaimPolicy } from '@shipde/contracts';
import {
  AUTHOR,
  ORIGIN,
  SECRET,
  allow,
  problems,
  failure,
  list,
  policy,
  registerClaimsHarness,
  roles,
  serve,
} from './claim-policies-harness';

registerClaimsHarness();

const TITLE = 'Tạo bản nháp chính sách khiếu nại';
const SENT: Partial<ClaimPolicy> = {
  carrier_code: 'GHTK',
  claim_category: 'LOST',
  trigger_event: 'PICKED_UP',
  deadline_days: 30,
  evidence_requirements: ['PACKING_VIDEO', 'INVOICE'],
  source_reference: 'Hợp đồng GHTK 2026, điều 7',
  effective_from: '2026-12-01',
  effective_to: null,
};
const created = (correlation = 'corr-create') => ({
  status: 201,
  json: { data: policy(3, SENT), meta: { correlation_id: correlation } },
});

type Answer = (route: Route) => unknown;
/** Grants the author permission, then serves the list and answers each POST in turn. */
async function mount(page: Page, posts: Answer[], grant = true) {
  if (grant) await page.route(`${ORIGIN}/api/v1/roles`, (r) => r.fulfill({ json: roles(AUTHOR) }));
  const bodies: unknown[] = [];
  let reads = 0;
  await serve(page, async (_url, route) => {
    if (route.request().method() !== 'POST') {
      reads += 1;
      return list([policy(1)]);
    }
    bodies.push(route.request().postDataJSON());
    return posts.shift()?.(route);
  });
  return { bodies, reads: () => reads };
}

async function openForm(page: Page) {
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click();
  return page.getByRole('dialog', { name: TITLE });
}

async function fill(sheet: Locator) {
  await sheet.getByLabel('Hãng vận chuyển').selectOption('GHTK');
  await sheet.getByLabel('Loại khiếu nại').selectOption('LOST');
  await sheet.getByLabel('Bắt đầu tính hạn từ').selectOption('PICKED_UP');
  await sheet.getByLabel('Số ngày khiếu nại').fill('30');
  // Ticked out of order: the command sends the published checklist order.
  await sheet.getByLabel('Hoá đơn').check();
  await sheet.getByLabel('Video đóng gói').check();
  await sheet.getByLabel('Nguồn chính sách').fill('  Hợp đồng GHTK 2026, điều 7 ');
  await sheet.getByLabel('Hiệu lực từ ngày').fill('2026-12-01');
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

test('a reader without the author grant gets no create action', async ({ page }) => {
  await mount(page, [], false);
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toHaveCount(0);
});

test('field errors, then one locked save; Enter cannot send twice; list refreshes', async ({
  page,
}) => {
  const hold = gate();
  const api = await mount(page, [
    async (route) => {
      await hold.opened;
      return created();
    },
  ]);
  const sheet = await openForm(page);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  const summary = sheet.getByTestId('draft-validation-summary');
  await expect(summary).toContainText('Có 7 trường cần sửa');
  await expect(sheet.getByLabel('Hãng vận chuyển')).toBeFocused();
  await expect(sheet.getByLabel('Hãng vận chuyển')).toHaveAttribute('aria-invalid', 'true');
  await fill(sheet);
  await sheet.getByLabel('Hiệu lực đến ngày').fill('2026-11-30');
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(summary).toContainText('Có 1 trường cần sửa');
  await expect(sheet.getByLabel('Hiệu lực đến ngày')).toBeFocused();
  await sheet.getByLabel('Hiệu lực đến ngày').fill('');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await sheet.getByLabel('Số ngày khiếu nại').press('Enter');
  await expect(sheet.getByRole('status')).toContainText('Đang lưu bản nháp');
  await expect(sheet.getByLabel('Nguồn chính sách')).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Đang lưu…' })).toBeDisabled();
  await expect.poll(() => api.bodies.length).toBe(1);
  await page.keyboard.press('Enter');
  await sheet.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  expect(api.bodies).toEqual([SENT]);
  const readsBefore = api.reads();
  hold.open();

  await expect(page.getByRole('dialog', { name: TITLE })).toBeHidden();
  const notice = page.getByTestId('draft-created');
  await expect(notice).toContainText('Đã tạo bản nháp phiên bản 3 cho GHTK · Thất lạc');
  await expect(notice).toContainText('corr-create');
  await expect.poll(api.reads).toBe(readsBefore + 1);
  expect(api.bodies).toHaveLength(1);
  // A new draft starts empty.
  const again = await openForm(page);
  await expect(again.getByLabel('Nguồn chính sách')).toHaveValue('');
});

test('an unknown outcome keeps the frozen command; retry resends it exactly', async ({ page }) => {
  allow(page, 503);
  const api = await mount(page, [
    () => ({
      ...failure(503, 'SERVICE_UNAVAILABLE', false),
      headers: { 'x-correlation-id': 'h-1' },
    }),
    () => created('corr-retry'),
  ]);
  const sheet = await openForm(page);
  await fill(sheet);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  const outcome = sheet.getByTestId('draft-outcome');
  await expect(outcome).toContainText('bản nháp có thể đã được tạo');
  await expect(outcome).toContainText('h-1');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(sheet.getByLabel('Nguồn chính sách')).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Lưu bản nháp' })).toBeDisabled();
  // Closing keeps the held command; reopening shows it, still locked.
  await sheet.getByRole('button', { name: `Đóng ${TITLE}` }).click();
  await page.getByRole('button', { name: 'Xem bản nháp đang chờ kết quả' }).click();
  await outcome.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('draft-created')).toContainText('corr-retry');
  expect(api.bodies).toEqual([SENT, SENT]);
});

test('400 marks the named field; 409 settles and the next save is a new command', async ({
  page,
}) => {
  allow(page, 400, 409);
  const fields = [{ field: 'source_reference', code: 'INVALID_VALUE', message: SECRET }];
  const bad = failure(400, 'VALIDATION_ERROR');
  const api = await mount(page, [
    () => ({ ...bad, json: { ...bad.json, error: { ...bad.json.error, fields } } }),
    () => failure(409, 'CONFLICT'),
    () => created(),
  ]);
  const sheet = await openForm(page);
  await fill(sheet);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(sheet.getByTestId('draft-outcome')).toContainText('chưa lưu gì');
  await expect(sheet.getByLabel('Nguồn chính sách')).toHaveAttribute('aria-invalid', 'true');
  await expect(sheet.getByText('Nhập nguồn chính sách, tối đa 512 ký tự')).toHaveCount(2);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await sheet.getByLabel('Nguồn chính sách').fill('Hợp đồng GHTK 2026, điều 7');
  await expect(sheet.getByTestId('draft-outcome')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(sheet.getByTestId('draft-outcome')).toContainText('vừa được tạo');
  await expect(sheet.getByTestId('draft-outcome')).toContainText('corr-409');
  await expect(sheet.getByLabel('Nguồn chính sách')).toBeEnabled();
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(page.getByTestId('draft-created')).toBeVisible();
  expect(api.bodies).toEqual([SENT, SENT, SENT]);
});

test('403 locks creating for the session with no retry', async ({ page }) => {
  allow(page, 403);
  const api = await mount(page, [() => failure(403, 'FORBIDDEN')]);
  const sheet = await openForm(page);
  await fill(sheet);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  const outcome = sheet.getByTestId('draft-outcome');
  await expect(outcome).toContainText('chưa được cấp quyền soạn');
  await expect(outcome.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Lưu bản nháp' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('draft-locked')).toContainText('corr-403');
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toHaveCount(0);
  expect(api.bodies).toHaveLength(1);
});

test('401 logs out only while this tab still holds the stored token', async ({ page }) => {
  allow(page, 401);
  // Round 4: a replaced answer is decided at its status line and its body read is cancelled.
  problems.get(page)!.aborts = true;
  const api = await mount(page, [
    async () => {
      await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
      return failure(401, 'SESSION_INVALID');
    },
  ]);
  const sheet = await openForm(page);
  await fill(sheet);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(sheet.getByTestId('draft-outcome')).toContainText('lần đăng nhập khác');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
  await expect(sheet.getByRole('button', { name: 'Lưu bản nháp' })).toBeDisabled();
  expect(api.bodies).toHaveLength(1);
});

test('401 for the stored token drops the session and shows sign-in', async ({ page }) => {
  allow(page, 401);
  await mount(page, [() => failure(401, 'SESSION_INVALID')]);
  const sheet = await openForm(page);
  await fill(sheet);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(page.getByTestId('signed-out')).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('a 201 that is not the version sent stays an unknown outcome', async ({ page }) => {
  const api = await mount(page, [
    () => ({
      status: 201,
      json: { data: policy(3, { ...SENT, deadline_days: 31 }), meta: { correlation_id: 'c' } },
    }),
  ]);
  const sheet = await openForm(page);
  await fill(sheet);
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(sheet.getByTestId('draft-outcome')).toContainText('có thể đã được tạo');
  await expect(sheet.getByRole('button', { name: 'Thử lại' })).toBeVisible();
  await expect(page.getByTestId('draft-created')).toHaveCount(0);
  expect(api.bodies).toHaveLength(1);
});

test('an unreadable permission check offers a re-check', async ({ page }) => {
  allow(page, 503);
  let calls = 0;
  await page.route(`${ORIGIN}/api/v1/roles`, (route) => {
    calls += 1;
    return calls === 1
      ? route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE' } } })
      : route.fulfill({ json: roles(AUTHOR) });
  });
  await mount(page, [], false);
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toBeVisible();
});
