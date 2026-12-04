import { test, expect, type Page } from '@playwright/test';
import { TIMEOUT, draftHarness } from './shipment-draft-harness';
import { draft, failure, versions } from './shipment-draft-fixtures';

// FEAT-SHP-01 Slice B (AC-SHP-01-09, D13 d and e): recovery after a 409 or an unknown save never
// writes back a value another operator saved since.
const h = draftHarness();
const { open, allow, sent } = h;
const cod = (page: Page) => page.getByLabel('Tiền thu hộ COD (VND)');
const weight = (page: Page) => page.getByLabel('Khối lượng (gram)');
const saveButton = (page: Page) => page.getByRole('button', { name: 'Lưu phiên bản mới' });

test('a 409 reload keeps only values the operator changed, compared by value', async ({ page }) => {
  allow(page, 409);
  await open(page, {
    get: [draft(3), draft(5, { cod_vnd: 300000 })],
    patch: [
      failure(409, 'VERSION_CONFLICT', { current_version: 5 }),
      draft(6, { cod_vnd: 300000, weight_gram: 600 }),
    ],
    list: [versions(3), versions(5), versions(6)],
  });
  // `0250000` is the stored 250000, so COD is not a change and must not survive the reload.
  await cod(page).fill('0250000');
  await weight(page).fill('600');
  await saveButton(page).click();
  await page.getByTestId('draft-conflict').getByRole('button').click();
  await expect(page.getByTestId('draft-reloaded')).toContainText('Đã tải phiên bản 5');
  await expect(cod(page)).toHaveValue('300000');
  await expect(weight(page)).toHaveValue('600');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 6.');
  expect(sent(page)).toEqual([
    { version: 3, weight_gram: 600 },
    { version: 5, weight_gram: 600 },
  ]);
});

test('an unknown save stays frozen through a failed discard; only a fresh read ends it', async ({
  page,
}) => {
  allow(page, 503);
  await open(page, {
    get: [draft(3), failure(503, 'SERVICE_UNAVAILABLE'), draft(5, { cod_vnd: 300000 })],
    patch: [failure(503, 'SERVICE_UNAVAILABLE')],
    list: [versions(3), versions(5)],
  });
  await cod(page).fill('1');
  await saveButton(page).click();
  const uncertain = page.getByTestId('draft-uncertain');
  await expect(uncertain).toBeVisible();
  // No merge reload is offered while the outcome is unknown: retry or discard only.
  await expect(uncertain.getByRole('button')).toHaveText(['Thử lưu lại', 'Bỏ lần lưu này']);
  await uncertain.getByRole('button', { name: 'Bỏ lần lưu này' }).click();
  await expect(page.getByTestId('draft-reload-error')).toContainText('corr-503');
  await expect(uncertain).toBeVisible();
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await expect(cod(page)).toHaveValue('1');
  await uncertain.getByRole('button', { name: 'Bỏ lần lưu này' }).click();
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(cod(page)).toHaveValue('300000');
  await expect(uncertain).toHaveCount(0);
  await expect(cod(page)).not.toHaveAttribute('readonly', '');
  await expect(saveButton(page)).toBeEnabled();
  expect(sent(page)).toEqual([{ version: 3, cod_vnd: 1 }]);
});

test('a retried unknown save answered 409 offers only a fresh reload, never a merge', async ({
  page,
}) => {
  allow(page, 503, 409);
  await open(page, {
    get: [draft(3), draft(5, { cod_vnd: 300000 })],
    patch: [
      failure(503, 'SERVICE_UNAVAILABLE'),
      failure(409, 'VERSION_CONFLICT', { current_version: 5 }),
    ],
    list: [versions(3), versions(5)],
  });
  await cod(page).fill('1');
  await saveButton(page).click();
  await page.getByRole('button', { name: 'Thử lưu lại' }).click();
  const conflict = page.getByTestId('draft-conflict');
  await expect(conflict).toContainText('có thể đã được ghi nhận');
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await expect(saveButton(page)).toHaveCount(0);
  await conflict.getByRole('button', { name: 'Tải phiên bản mới nhất' }).click();
  // The typed 1 may already be version 4; version 5 replaced it, so it is not carried over.
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(cod(page)).toHaveValue('300000');
  await expect(saveButton(page)).toBeEnabled();
  expect(sent(page)).toEqual([
    { version: 3, cod_vnd: 1 },
    { version: 3, cod_vnd: 1 },
  ]);
});

test('a retried unknown save answered 409 SHIPMENT_NOT_EDITABLE stays locked, then shows read-only', async ({
  page,
}) => {
  allow(page, 503, 409);
  await open(page, {
    get: [draft(3), draft(4, { status: 'CREATING', cod_vnd: 1 })],
    patch: [failure(503, 'SERVICE_UNAVAILABLE'), failure(409, 'SHIPMENT_NOT_EDITABLE')],
    list: [versions(3), versions(4)],
  });
  await cod(page).fill('1');
  await saveButton(page).click();
  await page.getByRole('button', { name: 'Thử lưu lại' }).click();
  // The first PATCH may have landed before the create claimed the draft: no edit, no save, no merge.
  const reload = page.getByRole('button', { name: 'Tải lại bản nháp' });
  await expect(reload).toBeVisible();
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await expect(saveButton(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Thử lưu lại' })).toHaveCount(0);
  await reload.click();
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 4');
  await expect(
    page.getByText('Bản nháp đã được gửi tạo vận đơn nên không sửa được nữa.')
  ).toBeVisible();
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await expect(saveButton(page)).toHaveCount(0);
  expect(sent(page)).toEqual([
    { version: 3, cod_vnd: 1 },
    { version: 3, cod_vnd: 1 },
  ]);
});

// Review round 3 (D13e): the frozen PATCH outlives a page reload in the same tab and session.
const reloadPage = async (page: Page) => {
  await page.reload();
  await h.mount(page);
};

test('a timed-out save survives a page reload; the retry resends the identical PATCH', async ({
  page,
}) => {
  await open(page, {
    get: [draft(3), draft(3), draft(4, { cod_vnd: 1, weight_gram: 600 })],
    patch: [TIMEOUT, draft(4, { cod_vnd: 1, weight_gram: 600 })],
    list: [versions(3), versions(3), versions(4), versions(4)],
  });
  await cod(page).fill('1');
  await weight(page).fill('600');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-uncertain')).toBeVisible();
  await reloadPage(page);
  const uncertain = page.getByTestId('draft-uncertain');
  await expect(uncertain).toBeVisible();
  await expect(cod(page)).toHaveValue('1');
  await expect(weight(page)).toHaveValue('600');
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await expect(saveButton(page)).toHaveCount(0);
  await uncertain.getByRole('button', { name: 'Thử lưu lại' }).click();
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 4.');
  const [first, retry] = sent(page);
  expect(retry).toEqual(first);
  expect(JSON.stringify(retry)).toBe(JSON.stringify(first));
  expect(first).toEqual({ version: 3, weight_gram: 600, cod_vnd: 1 });
  // The save re-reads the history; reloading before it lands would abort that read.
  await expect(page.getByTestId('draft-versions')).toContainText('4 (hiện tại)');
  // Saved: nothing frozen is restored by the next reload.
  await reloadPage(page);
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 4');
  await expect(uncertain).toHaveCount(0);
  await expect(saveButton(page)).toBeEnabled();
  expect(sent(page)).toHaveLength(2);
});

test('after a reload a failed first read keeps the save frozen; only a discard ends it', async ({
  page,
}) => {
  allow(page, 503);
  await open(page, {
    get: [
      draft(3),
      failure(503, 'SERVICE_UNAVAILABLE'),
      draft(3),
      draft(5, { cod_vnd: 300000 }),
      draft(5, { cod_vnd: 300000 }),
    ],
    patch: [TIMEOUT],
    list: [versions(3), versions(3), versions(5), versions(5)],
  });
  await cod(page).fill('1');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-uncertain')).toBeVisible();
  await reloadPage(page);
  const loadError = page.getByTestId('draft-load-error');
  await expect(loadError).toContainText('Chưa rõ lần lưu trước');
  await expect(loadError).not.toContainText('Dữ liệu chưa thay đổi');
  await loadError.getByRole('button', { name: 'Thử lại' }).click();
  const uncertain = page.getByTestId('draft-uncertain');
  await expect(uncertain).toBeVisible();
  await expect(cod(page)).toHaveValue('1');
  await uncertain.getByRole('button', { name: 'Bỏ lần lưu này' }).click();
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(cod(page)).toHaveValue('300000');
  await expect(uncertain).toHaveCount(0);
  // The fresh read re-reads the history; reloading before it lands would abort that read.
  await expect(page.getByTestId('draft-versions')).toContainText('5 (hiện tại)');
  await reloadPage(page);
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(uncertain).toHaveCount(0);
  await expect(saveButton(page)).toBeEnabled();
  expect(sent(page)).toEqual([{ version: 3, cod_vnd: 1 }]);
});

test('a 403 to a retried unknown save never says the data is unchanged', async ({ page }) => {
  allow(page, 503, 403);
  await open(page, {
    patch: [failure(503, 'SERVICE_UNAVAILABLE'), failure(403, 'PERMISSION_DENIED')],
  });
  await cod(page).fill('1');
  await saveButton(page).click();
  await page.getByRole('button', { name: 'Thử lưu lại' }).click();
  const forbidden = page.getByTestId('draft-forbidden');
  await expect(forbidden).toContainText('Chưa rõ lần lưu trước đã được ghi nhận hay chưa.');
  await expect(page.getByText('Dữ liệu chưa thay đổi')).toHaveCount(0);
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await expect(page.getByTestId('draft-uncertain')).toBeVisible();
  expect(sent(page)).toEqual([
    { version: 3, cod_vnd: 1 },
    { version: 3, cod_vnd: 1 },
  ]);
});

// Review round 4 (D13e): a save that could not be kept for a reload never leaves, and "outcome
// unknown" itself survives a reload.
test('a save that cannot be kept for a page reload is never sent', async ({ page }) => {
  await open(page, {});
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await cod(page).fill('1');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-unprepared')).toContainText('chưa gửi gì đi');
  await expect(page.getByTestId('draft-uncertain')).toHaveCount(0);
  await expect(cod(page)).not.toHaveAttribute('readonly', '');
  await expect(cod(page)).toHaveValue('1');
  await expect(saveButton(page)).toBeEnabled();
  expect(sent(page)).toEqual([]);
});

test('a retry answered 409, then a reload whose first read fails, still says the outcome is unknown', async ({
  page,
}) => {
  allow(page, 503, 409);
  await open(page, {
    get: [draft(3), failure(503, 'SERVICE_UNAVAILABLE'), draft(5, { cod_vnd: 300000 })],
    patch: [
      failure(503, 'SERVICE_UNAVAILABLE'),
      failure(409, 'VERSION_CONFLICT', { current_version: 5 }),
    ],
    list: [versions(3), versions(5)],
  });
  await cod(page).fill('1');
  await saveButton(page).click();
  await page.getByRole('button', { name: 'Thử lưu lại' }).click();
  await expect(page.getByTestId('draft-conflict')).toContainText('có thể đã được ghi nhận');
  await reloadPage(page);
  const loadError = page.getByTestId('draft-load-error');
  await expect(loadError).toContainText('Chưa rõ lần lưu trước');
  await expect(loadError).not.toContainText('Dữ liệu chưa thay đổi');
  await loadError.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(cod(page)).toHaveValue('300000');
  await expect(saveButton(page)).toBeEnabled();
  // A successful read ends "outcome unknown", in memory and in the tab's storage.
  const kept = () =>
    page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('shipde.draft')));
  await expect.poll(kept).toEqual([]);
  expect(sent(page)).toHaveLength(2);
});
