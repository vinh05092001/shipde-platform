import { expect, test, type Page } from '@playwright/test';
import {
  ACCOUNT,
  buildBundle,
  draft,
  failure,
  linked,
  openPage,
  plan,
  SERVER_TEXT,
  SHIPMENT,
  type Harness,
} from './waybill-link-harness';

// FEAT-SHP-04 Slice B (AC-SHP-04-06, D10). Stubbed transport: proves how SCR-SHIP-01's link form
// uses the A1 contract. Tenant scope, RBAC and the stored link are covered by the A1 supertests.
let script: string;
test.beforeAll(async () => {
  script = await buildBundle();
});

let h: Harness;
test.beforeEach(() => {
  h = { draft: [draft(2)], plan: [plan()], link: [], posts: [], problems: [] };
});
test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const fill = async (page: Page, waybill = 'ghn123') => {
  await page.getByLabel('Tài khoản hãng').selectOption(ACCOUNT);
  await page.getByLabel('Mã vận đơn').fill(waybill);
  await page.getByLabel('Nơi tạo vận đơn').selectOption('MANUAL');
};
const submit = (page: Page) => page.getByTestId('link-submit').click();
const body = (version: number, waybill = 'ghn123') => ({
  version,
  carrier_account_id: ACCOUNT,
  waybill_code: waybill,
  source: 'MANUAL',
});

test('validates every field, shows pending, then the linked shipment', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  h.link = [
    async (route) => {
      await held;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(linked(201, 2, 'ghn123').json),
      });
    },
  ];
  await openPage(page, script, h);
  await submit(page);
  await expect(page.locator('[aria-invalid="true"]')).toHaveCount(3);
  expect(h.posts).toEqual([]);
  await page.getByLabel('Mã vận đơn').fill('GHN 123');
  await expect(page.getByText('không có khoảng trắng')).toBeVisible();
  await fill(page);
  await submit(page);
  await expect(page.getByTestId('link-submit')).toHaveText('Đang liên kết…');
  await expect(page.getByTestId('link-submit')).toBeDisabled();
  await expect(page.getByLabel('Mã vận đơn')).toBeDisabled();
  release();
  await expect(page.getByTestId('link-success')).toContainText('Đã liên kết vận đơn GHN123');
  await expect(page.getByRole('link', { name: 'Xem vận đơn' })).toHaveAttribute(
    'href',
    `/shipments/${SHIPMENT}/tracking`
  );
  expect(h.posts).toEqual([body(2)]);
});

test('a lost answer freezes the link and the retry resends exactly it', async ({ page }) => {
  h.link = ['drop', linked(200, 2, 'ghn123')];
  await openPage(page, script, h);
  await fill(page);
  await submit(page);
  await expect(page.getByTestId('link-error')).toContainText('có thể đã được liên kết');
  await expect(page.getByLabel('Mã vận đơn')).toBeDisabled();
  await expect(page.getByTestId('link-submit')).toHaveText('Thử lại');
  await submit(page);
  await expect(page.getByTestId('link-success')).toBeVisible();
  expect(h.posts).toEqual([body(2), body(2)]);
});

test('conflicts: a stale version reloads and keeps the input, a used waybill marks the field', async ({
  page,
}) => {
  h.draft = [draft(2), draft(4)];
  h.link = [
    failure(409, 'VERSION_CONFLICT', { current_version: 4 }),
    failure(409, 'WAYBILL_ALREADY_LINKED'),
  ];
  await openPage(page, script, h);
  await fill(page);
  await submit(page);
  await expect(page.getByTestId('link-error')).toContainText('Phiên bản hiện tại: 4');
  await expect(page.getByTestId('link-form').getByText(/Bản nháp phiên bản 4 /)).toBeVisible();
  await expect(page.getByLabel('Mã vận đơn')).toHaveValue('ghn123');
  await submit(page);
  await expect(page.getByText('đã thuộc một vận đơn khác')).toBeVisible();
  await expect(page.getByLabel('Mã vận đơn')).toHaveAttribute('aria-invalid', 'true');
  expect(h.posts).toEqual([body(2), body(4)]);
});

test('a draft linked elsewhere ends the form with a way back', async ({ page }) => {
  h.link = [failure(409, 'SHIPMENT_ALREADY_LINKED')];
  await openPage(page, script, h);
  await fill(page);
  await submit(page);
  await expect(page.getByTestId('link-ended')).toContainText(
    'đã được liên kết với một vận đơn khác'
  );
  await expect(page.getByRole('link', { name: 'Về bản nháp' })).toBeVisible();
});

test('forbidden is a dedicated locked state', async ({ page }) => {
  h.link = [failure(403, 'PERMISSION_DENIED')];
  await openPage(page, script, h);
  await fill(page);
  await submit(page);
  await expect(page.getByTestId('link-ended')).toContainText('không có quyền liên kết');
  await expect(page.getByTestId('link-form')).toHaveCount(0);
});

test('an expired session signs out to the sign-in prompt', async ({ page }) => {
  h.link = [failure(401, 'SESSION_INVALID')];
  await openPage(page, script, h);
  await fill(page);
  await submit(page);
  await expect(page.getByTestId('link-signed-out')).toBeVisible();
});

test('a draft that is no longer a draft and a load failure have their own states', async ({
  page,
}) => {
  h.draft = [failure(503), draft(3, 'CREATED')];
  await openPage(page, script, h);
  await expect(page.getByTestId('link-load-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('link-not-draft')).toBeVisible();
  await expect(page.getByTestId('link-form')).toHaveCount(0);
});
