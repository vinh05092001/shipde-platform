import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import {
  buildSupportBundle,
  created,
  DESCRIPTION,
  failure,
  noDraft,
  reply,
  SERVER_TEXT,
  serverDraft,
  stubSupportPage,
  SUBJECT,
  type Handler,
  type SupportHarness,
} from './support-request-fixtures';

// FEAT-COM-08 Slice B. Stubbed transport only: these tests prove how SCR-SUP-02 uses the A1 draft
// contract. Tenant scope, versions and expiry are covered by the API Supertests.
let script: string;
test.beforeAll(async () => {
  script = await buildSupportBundle();
});

let h: SupportHarness;
test.beforeEach(async ({ page }) => {
  h = await stubSupportPage(page, script);
});

test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

type Win = { renderNew: () => void; remountApp: () => void };
const SAVED_AT = '2026-12-02T03:04:05.000Z';
const OLD = { subject: 'Bản cũ đã lưu', description: 'Nội dung bản nháp đã lưu trên máy chủ.' };
const status = (page: Page) => page.getByTestId('support-draft-status');
const puts = () => h.drafts.filter((entry) => entry.method === 'PUT');
const openNew = async (page: Page) => {
  await page.evaluate(() => (window as unknown as Win).renderNew());
  await expect(page.getByRole('heading', { name: 'Gửi yêu cầu hỗ trợ' })).toBeVisible();
};
/** Answers the given handlers in order, then behaves as if no draft is stored. */
const answers =
  (...list: Handler[]): Handler =>
  (route) =>
    (list.shift() ?? noDraft)(route);
const readsDraft =
  (version: number, fields: Record<string, string>): Handler =>
  (route) =>
    route.request().method() === 'GET'
      ? reply(route, 200, serverDraft(version, fields, SAVED_AT))
      : noDraft(route);

/** Signs in again on '/' and comes back: a new token for `userId` in shop `m`. */
async function signInAgain(page: Page, userId: string, token: string) {
  await page.evaluate(
    ([id, value]) => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp, v: value }))}.x`);
      localStorage.setItem('shipde_user', JSON.stringify({ id, role: 'OWNER', full_name: 'A' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
      (window as unknown as Win).remountApp();
    },
    [userId, token]
  );
  await openNew(page);
  return page.evaluate(() => localStorage.getItem('shipde_token'));
}

test('AC-COM-08-09: text unsaved at a 401 is saved after the same user signs in again', async ({
  page,
}) => {
  allow(401);
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  await page.getByLabel('Mô tả *').fill(DESCRIPTION);
  await expect(status(page)).toContainText('Đã lưu bản nháp lúc');
  expect(puts().map((entry) => entry.body)).toEqual([
    { version: null, fields: { subject: SUBJECT, description: DESCRIPTION } },
  ]);
  h.draft = (route) => reply(route, 401, '');
  await page.getByLabel('Mô tả *').fill(`${DESCRIPTION} Thêm chi tiết.`);
  await expect(page.getByTestId('support-signed-out')).toBeVisible();
  await expect(status(page)).toContainText('sẽ được lưu sau khi bạn đăng nhập lại');
  await expect(page.getByLabel('Mô tả *')).toHaveValue('');
  h.draft = readsDraft(1, { subject: SUBJECT, description: DESCRIPTION });
  const token = await signInAgain(page, 'u', 'second');
  await expect(status(page)).toContainText('Đã lưu bản nháp lúc');
  const last = puts().at(-1)!;
  expect(last.token).toBe(token);
  expect(last.body).toEqual({
    version: 1,
    fields: { subject: SUBJECT, description: `${DESCRIPTION} Thêm chi tiết.` },
  });
  await expect(page.getByTestId('support-draft-recover')).toHaveCount(0);
});

test('AC-COM-08-09: another user signing in never sees or sends the text', async ({ page }) => {
  allow(401);
  h.draft = answers(noDraft, (route) => reply(route, 401, ''));
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  await expect(page.getByTestId('support-signed-out')).toBeVisible();
  h.draft = noDraft;
  await signInAgain(page, 'other-user', 'third');
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue('');
  await page.waitForTimeout(1500);
  expect(JSON.stringify(h.drafts.slice(2))).not.toContain(SUBJECT);
});

test('another tab signing out hides the current draft immediately', async ({ page }) => {
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  const other = await page.context().newPage();
  try {
    const url = new URL('/other-tab', page.url()).href;
    await other.route(url, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html></html>' })
    );
    await other.goto(url);
    await other.evaluate(() => localStorage.removeItem('shipde_token'));
    await expect(page.getByTestId('support-signed-out')).toBeVisible();
    await expect(page.getByLabel('Tiêu đề *')).toHaveValue('');
    await expect(page.getByTestId('support-submit')).toBeDisabled();
  } finally {
    await other.close();
  }
});

test('AC-COM-08-09: after sign-in the saved draft is offered and restored by keyboard', async ({
  page,
}) => {
  h.draft = readsDraft(2, OLD);
  await openNew(page);
  const offer = page.getByTestId('support-draft-recover');
  await expect(offer.getByRole('heading', { name: 'Khôi phục bản nháp' })).toBeVisible();
  await expect(offer).toContainText('10:04 02/12/2026');
  await expect(offer).toContainText(OLD.subject);
  expect((await new AxeBuilder({ page }).include('form').analyze()).violations).toEqual([]);
  await expect(page.getByLabel('Tiêu đề *')).toHaveAttribute('readonly', '');
  await expect(page.getByTestId('support-submit')).toBeDisabled();
  await offer.getByRole('button', { name: 'Khôi phục bản nháp' }).focus();
  await page.keyboard.press('Enter');
  await expect(offer).toHaveCount(0);
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue(OLD.subject);
  await expect(page.getByLabel('Mô tả *')).toHaveValue(OLD.description);
  await expect(status(page)).toContainText('Đã lưu bản nháp lúc 10:04 02/12/2026');
  await page.getByLabel('Tiêu đề *').fill(`${OLD.subject} mới`);
  await expect
    .poll(() => puts().at(-1)?.body)
    .toEqual({
      version: 2,
      fields: { subject: `${OLD.subject} mới`, description: OLD.description },
    });
});

test('AC-COM-08-09: discarding the offered draft deletes it and starts afresh', async ({
  page,
}) => {
  h.draft = answers(readsDraft(2, OLD));
  await openNew(page);
  await page.getByRole('button', { name: 'Bỏ bản nháp' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('support-draft-recover')).toHaveCount(0);
  await expect.poll(() => h.drafts.map((entry) => entry.method)).toEqual(['GET', 'DELETE']);
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue('');
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  await expect
    .poll(() => puts().at(-1)?.body)
    .toEqual({
      version: null,
      fields: { subject: SUBJECT, description: '' },
    });
});

test('AC-COM-08-09: a refused discard keeps the offer, says so and can be retried', async ({
  page,
}) => {
  allow(500);
  h.draft = answers(readsDraft(2, OLD), (route) => reply(route, 500, failure('INTERNAL_ERROR')));
  await openNew(page);
  const offer = page.getByTestId('support-draft-recover');
  await offer.getByRole('button', { name: 'Bỏ bản nháp' }).click();
  await expect(page.getByTestId('support-draft-discard-failed')).toContainText(
    'Chưa bỏ được bản nháp'
  );
  await expect(offer).toBeVisible();
  await expect(page.getByTestId('support-submit')).toBeDisabled();
  await offer.getByRole('button', { name: 'Bỏ bản nháp' }).click();
  await expect(offer).toHaveCount(0);
  expect(h.drafts.map((entry) => entry.method)).toEqual(['GET', 'DELETE', 'DELETE']);
});

test('AC-COM-08-10: the create names the saved draft; the API discards it, no DELETE follows', async ({
  page,
}) => {
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  await page.getByLabel('Mô tả *').fill(DESCRIPTION);
  await expect(status(page)).toContainText('Đã lưu bản nháp lúc');
  const saves = puts().map((entry) => ({ writer: entry.writer as string }));
  h.create = (route) => created(route);
  await page.getByTestId('support-submit').click();
  await expect(page.getByTestId('support-created')).toBeVisible();
  // D8 round 7: the version last saved (noDraft numbers saves 1, 2, ...) and this form's writer.
  expect(h.sent[0].body).toMatchObject({
    subject: SUBJECT,
    description: DESCRIPTION,
    draft_version: saves.length,
    draft_writer: saves[0].writer,
  });
  // D8 round 9: a create id of its own, recorded on the tombstone this create writes.
  expect((h.sent[0].body as { draft_create_id?: unknown }).draft_create_id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  expect(saves.every((save) => save.writer === saves[0].writer)).toBe(true);
  expect(saves[0].writer).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  const count = h.drafts.length;
  await page.waitForTimeout(1500);
  expect(h.drafts).toHaveLength(count);
  expect(h.drafts.map((entry) => entry.method)).not.toContain('DELETE');
});

test('AC-COM-08-10: a 409 shows the newer draft and lets the user choose', async ({ page }) => {
  allow(409);
  const conflict =
    (version: number): Handler =>
    (route) =>
      reply(route, 409, {
        error: {
          code: 'CONFLICT',
          message: SERVER_TEXT,
          retryable: false,
          current_version: version,
        },
        meta: { correlation_id: 'corr-conflict' },
      });
  const newer = { subject: 'Bản từ thẻ khác', description: 'Nội dung được lưu ở thẻ khác.' };
  h.draft = answers(noDraft, conflict(3), readsDraft(3, newer), noDraft);
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  const offer = page.getByTestId('support-draft-conflict');
  await expect(offer.getByRole('heading')).toHaveText('Bản nháp đã được lưu ở nơi khác');
  await expect(offer).toContainText(newer.subject);
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue(SUBJECT);
  await expect(page.getByLabel('Tiêu đề *')).toHaveAttribute('readonly', '');
  await offer.getByRole('button', { name: 'Giữ nội dung đang nhập' }).click();
  await expect
    .poll(() => puts().at(-1)?.body)
    .toEqual({
      version: 3,
      fields: { subject: SUBJECT, description: '' },
    });
  await expect(status(page)).toContainText('Đã lưu bản nháp lúc');
  h.draft = answers(conflict(5), readsDraft(5, newer));
  await page.getByLabel('Mô tả *').fill(DESCRIPTION);
  await page.getByRole('button', { name: 'Dùng bản nháp đã lưu' }).click();
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue(newer.subject);
  await expect(page.getByLabel('Mô tả *')).toHaveValue(newer.description);
  await expect(page.getByTestId('support-draft-conflict')).toHaveCount(0);
  expect(puts()).toHaveLength(3);
});

function allow(...statuses: number[]) {
  h.allowed.push(...statuses);
}
