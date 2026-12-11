import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { draftHarness } from './shipment-draft-harness';
import { draft, failure, versions, type Stub, USER } from './shipment-draft-fixtures';

// FEAT-SHP-01 Slice B (AC-SHP-01-09): the real DraftSection against stubbed draft answers, each
// checked against its OpenAPI response schema by the harness before it is served.
const h = draftHarness();
const { open, allow, sent } = h;
const cod = (page: Page) => page.getByLabel('Tiền thu hộ COD (VND)');
const saveButton = (page: Page) => page.getByRole('button', { name: 'Lưu phiên bản mới' });
const deferred = () => {
  let release!: (r: Stub) => void;
  const promise = new Promise<Stub>((r) => (release = r));
  return { promise, release };
};

test('a save sends only the change from the loaded version and shows the new one', async ({
  page,
}) => {
  const reply = deferred();
  await open(page, { patch: [reply.promise] });
  const section = page.getByTestId('draft-section');
  await expect(section.getByRole('link', { name: 'Xem đơn gốc' })).toHaveAttribute(
    'href',
    `/orders/${USER}`
  );
  await expect(section).not.toContainText(USER);
  await expect(page.getByTestId('draft-versions').getByRole('row')).toHaveCount(4);
  await cod(page).fill('260000');
  await page.getByLabel('Người trả phí').selectOption('SHOP');
  await saveButton(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'Đang lưu…' })).toBeVisible();
  // Enter and further presses while pending send nothing more.
  await cod(page).press('Enter');
  await expect(cod(page)).toHaveAttribute('readonly', '');
  reply.release(draft(4, { cod_vnd: 260000, fee_payer: 'SHOP' }));
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 4.');
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 4');
  await expect(page.getByTestId('draft-versions')).toContainText('4 (hiện tại)');
  expect(sent(page)).toEqual([{ version: 3, cod_vnd: 260000, fee_payer: 'SHOP' }]);
  const axe = new AxeBuilder({ page }).include('#root');
  expect((await axe.analyze()).violations).toEqual([]);
});

test('409 keeps the typed values; reload takes the new version and the next save uses it', async ({
  page,
}) => {
  allow(page, 409);
  await open(page, {
    get: [draft(3), draft(5, { note: 'Giao giờ hành chính' })],
    patch: [
      failure(409, 'VERSION_CONFLICT', { current_version: 5 }),
      draft(6, { cod_vnd: 270000 }),
    ],
    list: [versions(3), versions(5), versions(6)],
  });
  await cod(page).fill('270000');
  await saveButton(page).click();
  const conflict = page.getByTestId('draft-conflict');
  await expect(conflict).toContainText('phiên bản 5');
  await expect(cod(page)).toHaveValue('270000');
  await conflict.getByRole('button', { name: 'Tải phiên bản mới nhất' }).click();
  await expect(page.getByTestId('draft-reloaded')).toContainText('Đã tải phiên bản 5');
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(cod(page)).toHaveValue('270000');
  // Untouched fields take the other save's values, so its note is kept, not cleared.
  await expect(page.getByLabel('Ghi chú cho hãng')).toHaveValue('Giao giờ hành chính');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 6.');
  expect(sent(page)).toEqual([
    { version: 3, cod_vnd: 270000 },
    { version: 5, cod_vnd: 270000 },
  ]);
  await expect(page.getByText('backend diagnostic')).toHaveCount(0);
});

test('an unknown outcome freezes the request; retry resends it exactly', async ({ page }) => {
  allow(page, 503);
  await open(page, { patch: [failure(503, 'SERVICE_UNAVAILABLE'), draft(4, { cod_vnd: 1 })] });
  await cod(page).fill('1');
  await saveButton(page).click();
  const uncertain = page.getByTestId('draft-uncertain');
  await expect(uncertain).toContainText('corr-503');
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await uncertain.getByRole('button', { name: 'Thử lưu lại' }).click();
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 4.');
  expect(sent(page)).toEqual([
    { version: 3, cod_vnd: 1 },
    { version: 3, cod_vnd: 1 },
  ]);
});

test('every invalid field is listed and nothing is sent; a 400 sends nothing again', async ({
  page,
}) => {
  allow(page, 400);
  await open(page, {
    patch: [
      failure(400, 'VALIDATION_ERROR', {
        fields: [{ field: 'cod_vnd', code: 'INVALID', message: 'x' }],
      }),
    ],
  });
  await page.getByLabel('Khối lượng (gram)').fill('1,5');
  await page.getByLabel('Dài (cm)').fill('10');
  await cod(page).fill('-1');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-problems')).toContainText('Có 3 trường cần sửa');
  expect(sent(page)).toEqual([]);
  await page.getByLabel('Khối lượng (gram)').fill('600');
  await page.getByLabel('Dài (cm)').fill('');
  await cod(page).fill('5');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-rejected')).toContainText('Tiền thu hộ COD (VND)');
  await expect(saveButton(page)).toBeEnabled();
  await page.getByLabel('Ghi chú cho hãng').fill('Gọi trước khi giao');
  await expect(page.getByTestId('draft-rejected')).toBeVisible();
  expect(sent(page)).toHaveLength(1);
});

test('403 on save locks editing at once; 401 on load signs out', async ({ page }) => {
  allow(page, 403, 401);
  await open(page, { patch: [failure(403, 'PERMISSION_DENIED')] });
  await cod(page).fill('9');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-forbidden')).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0);
  await expect(cod(page)).toHaveAttribute('readonly', '');
  h.gets = [failure(401, 'SESSION_INVALID', { next_action: 'LOGIN' })];
  await page.reload();
  await h.mount(page);
  await expect(page.getByTestId('draft-load-error')).toContainText('Phiên đăng nhập đã hết hạn');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('expired'))).toBe('1');
});

test('history pages through older versions; a non-draft is read-only', async ({ page }) => {
  await open(page, {
    get: [draft(25, { status: 'CREATING' })],
    list: [versions(25, 25, 1), versions(25, 25, 2), versions(25, 25, 1)],
  });
  await expect(page.getByText('không sửa được nữa')).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Cũ hơn' }).click();
  await expect(page.getByText('Trang 2/2')).toBeVisible();
  await expect(page.getByTestId('draft-versions').getByRole('row')).toHaveCount(6);
  await page.getByRole('button', { name: 'Mới hơn' }).click();
  await expect(page.getByText('Trang 1/2')).toBeVisible();
  expect(h.pages(page)).toEqual([
    '?page=1&page_size=20',
    '?page=2&page_size=20',
    '?page=1&page_size=20',
  ]);
});
