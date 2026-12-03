import { test, expect, type Page } from '@playwright/test';
import { draftHarness } from './shipment-draft-harness';
import { draft, failure, versions } from './shipment-draft-fixtures';

// FEAT-SHP-01 Slice B review round 5: a refused storage write never lets a reload re-offer a
// settled PATCH (D13e), and the note is never cut by the browser's UTF-16 count (AC-SHP-01-09).
const h = draftHarness();
const { open, allow, sent } = h;
const cod = (page: Page) => page.getByLabel('Tiền thu hộ COD (VND)');
const note = (page: Page) => page.getByLabel('Ghi chú cho hãng');
const saveButton = (page: Page) => page.getByRole('button', { name: 'Lưu phiên bản mới' });
const keys = (page: Page) =>
  page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('shipde.draft')));

/** An unknown save, then its retry answered 409: the retry settles the frozen PATCH. */
async function retryAnswered409(page: Page, refuse: { remove: boolean }) {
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
  await expect(page.getByTestId('draft-uncertain')).toBeVisible();
  // The preflight of the retry may write the frozen PATCH; only the settling write is refused.
  await page.evaluate((remove) => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (v.includes('"unsure"')) throw new DOMException('full', 'QuotaExceededError');
      set.call(this, k, v);
    };
    if (remove)
      Storage.prototype.removeItem = () => {
        throw new DOMException('blocked', 'SecurityError');
      };
  }, refuse.remove);
  await page.getByRole('button', { name: 'Thử lưu lại' }).click();
}

test('a refused "unknown" write removes the frozen PATCH, so a reload never offers it again', async ({
  page,
}) => {
  await retryAnswered409(page, { remove: false });
  await expect(page.getByTestId('draft-conflict')).toContainText('có thể đã được ghi nhận');
  await expect.poll(() => keys(page)).toEqual([]);
  await page.reload();
  await h.mount(page);
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(page.getByRole('button', { name: 'Thử lưu lại' })).toHaveCount(0);
  await expect(cod(page)).toHaveValue('300000');
  expect(sent(page)).toHaveLength(2);
});

test('when the frozen PATCH cannot be removed either, the tab locks with no retry', async ({
  page,
}) => {
  await retryAnswered409(page, { remove: true });
  await expect(page.getByTestId('draft-stranded')).toContainText('mở lại trang bản nháp');
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('draft-section')).toHaveCount(0);
  expect(sent(page)).toHaveLength(2);
});

test('a pasted emoji note is kept whole up to 500 code points; over it is a field error', async ({
  page,
}) => {
  allow(page);
  await open(page, { patch: [draft(4, { note: '😀'.repeat(300) })] });
  await note(page).fill('😀'.repeat(300));
  await expect(note(page)).toHaveValue('😀'.repeat(300));
  await expect(page.getByText('300/500 ký tự')).toBeVisible();
  await saveButton(page).click();
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 4.');
  expect(sent(page)).toEqual([{ version: 3, note: '😀'.repeat(300) }]);
  await note(page).fill('😀'.repeat(501));
  await expect(note(page)).toHaveValue('😀'.repeat(501));
  await saveButton(page).click();
  await expect(note(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#draft-note-error')).toHaveText('Ghi chú tối đa 500 ký tự');
  expect(sent(page)).toHaveLength(1);
});
