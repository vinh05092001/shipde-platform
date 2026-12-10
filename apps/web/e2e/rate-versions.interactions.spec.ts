import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  AUTHOR_ID,
  ME,
  SECRET,
  SUBMITTER_ID,
  VERSION_ID,
  allow,
  failure,
  grant,
  mount,
  one,
  openVersion,
  problems,
  rateVersion,
  registerRateVersionHarness,
  serveReview,
  signInAs,
} from './rate-versions-harness';

registerRateVersionHarness();

const AUTHOR = 'reconciliation:author_rate_policy';
const APPROVE = 'reconciliation:approve_rate_policy';
const pending = rateVersion();
const draft = rateVersion({ status: 'DRAFT', submitted_by: null, submitted_at: null });
const approved = rateVersion({
  status: 'APPROVED',
  reviewed_by: ME,
  reviewed_at: '2026-12-02T05:00:00.000Z',
});

test('AC-RATE-03-07: a non-UUID sends nothing; a UUID opens the version with its review trail', async ({
  page,
}) => {
  const reads = await mount(page, () => one(pending));
  await expect(page.getByTestId('state-not-opened')).toBeVisible();
  await openVersion(page, 'not-an-id');
  await expect(page.getByRole('alert')).toContainText('36 ký tự');
  expect(reads()).toBe(0);
  const idInput = page.getByLabel('Mã phiên bản biểu giá');
  await expect(idInput).toHaveAttribute('aria-invalid', 'true');
  await expect(idInput).toBeFocused();
  await openVersion(page, ` ${VERSION_ID.toUpperCase()} `);
  const view = page.getByTestId(`rate-version-${VERSION_ID}`);
  await expect(view).toContainText('GHN_STANDARD');
  await expect(view).toContainText('Chờ duyệt');
  await expect(view).toContainText('Phụ lục 1, điều 3');
  await expect(view).toContainText(AUTHOR_ID);
  await expect(view).toContainText(SUBMITTER_ID);
  for (const actorId of [AUTHOR_ID, SUBMITTER_ID]) {
    const reference = view.getByText(actorId, { exact: true });
    await expect(reference).toBeHidden();
    await reference.locator('xpath=ancestor::details/summary').click();
    await expect(reference).toBeVisible();
  }
  expect(new URL(page.url()).searchParams.get('id')).toBe(VERSION_ID);
  // A viewer without grants is offered no action.
  await expect(page.getByTestId('rate-version-actions').getByRole('button')).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-RATE-03-07: 404, 403 and 5xx have their own state and no server text', async ({
  page,
}) => {
  allow(page, 404, 403, 503);
  const reads = await mount(page, (read) => {
    if (read === 1) return failure(404, 'NOT_FOUND');
    if (read === 2) return failure(503, 'SERVICE_UNAVAILABLE');
    if (read === 3) return one(pending);
    return failure(403, 'FORBIDDEN');
  });
  await openVersion(page, VERSION_ID);
  await expect(page.getByTestId('state-not-found')).toContainText('corr-404');
  await openVersion(page, '00000000-0000-4000-8000-000000000008');
  await expect(page.getByTestId('state-error')).toContainText('corr-503');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId(`rate-version-${VERSION_ID}`)).toBeVisible();
  await openVersion(page, '00000000-0000-4000-8000-000000000009');
  await expect(page.getByTestId('state-forbidden')).toContainText('corr-403');
  await expect(page.getByTestId('state-forbidden').getByRole('status')).toBeVisible();
  await expect(page.getByText('corr-403', { exact: true })).toBeHidden();
  await page.getByTestId('state-forbidden').getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('corr-403', { exact: true })).toBeVisible();
  expect(reads()).toBe(4);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('AC-RATE-03-08: the author submits a draft; one POST while every action is disabled', async ({
  page,
}) => {
  await signInAs(page, AUTHOR_ID);
  await grant(page, AUTHOR, APPROVE);
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const calls = await serveReview(page, async () => {
    await held;
    return one({ ...draft, status: 'PENDING_REVIEW', submitted_by: AUTHOR_ID }, 'corr-review');
  });
  const reads = await mount(page, () => one(draft));
  await openVersion(page, VERSION_ID);
  const submit = page.getByRole('button', { name: 'Gửi duyệt' });
  await submit.click();
  await expect(submit).toBeDisabled();
  await submit.click({ force: true });
  release();
  await expect(page.getByTestId('review-done')).toContainText('corr-review');
  await expect(page.getByTestId(`rate-version-${VERSION_ID}`)).toContainText('Chờ duyệt');
  expect(calls).toEqual([{ id: VERSION_ID, action: 'submit', body: {} }]);
  expect(reads()).toBe(1);
  // Now its author: the review is locked with the self-review note.
  await expect(page.getByTestId('self-review-note')).toContainText('không thể tự duyệt');
  await expect(page.getByRole('button', { name: /^(Duyệt|Từ chối)$/ })).toHaveCount(0);
});

test('AC-RATE-03-08: the submitter sees no review buttons, only the self-review note', async ({
  page,
}) => {
  await signInAs(page, SUBMITTER_ID);
  await grant(page, APPROVE);
  await mount(page, () => one(pending));
  await openVersion(page, VERSION_ID);
  await expect(page.getByTestId('self-review-note')).toContainText('không thể tự duyệt');
  await expect(page.getByRole('button', { name: /^(Duyệt|Từ chối)$/ })).toHaveCount(0);
});

test('AC-RATE-03-08: a different approver opens a linked version and approves it', async ({
  page,
}) => {
  await grant(page, APPROVE);
  await page.evaluate((id) => history.replaceState(null, '', `/?id=${id}`), VERSION_ID);
  const calls = await serveReview(page, () => one(approved, 'corr-review'));
  const reads = await mount(page, () => one(pending));
  await page.getByRole('button', { name: 'Duyệt', exact: true }).click();
  await expect(page.getByTestId('review-done')).toContainText('corr-review');
  await expect(page.getByTestId(`rate-version-${VERSION_ID}`)).toContainText('Đã duyệt');
  expect(calls).toEqual([{ id: VERSION_ID, action: 'approve', body: {} }]);
  expect(reads()).toBe(1);
});

test('AC-RATE-03-09: reject checks the reason in the browser, then sends it untrimmed', async ({
  page,
}) => {
  await grant(page, APPROVE);
  const rejected = rateVersion({
    status: 'REJECTED',
    reviewed_by: ME,
    reviewed_at: '2026-12-02T05:00:00.000Z',
    review_note: '  Sai mã dịch vụ ',
  });
  const calls = await serveReview(page, () => one(rejected));
  await mount(page, () => one(pending));
  await openVersion(page, VERSION_ID);
  await page.getByRole('button', { name: 'Từ chối', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Xác nhận từ chối' });
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Hãy nhập lý do');
  await page.getByLabel('Lý do từ chối').fill('x'.repeat(501));
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('500');
  expect(calls).toEqual([]);
  await page.getByLabel('Lý do từ chối').fill('  Sai mã dịch vụ ');
  await confirm.click();
  await expect(page.getByTestId(`rate-version-${VERSION_ID}`)).toContainText('Bị từ chối');
  expect(calls).toEqual([
    { id: VERSION_ID, action: 'reject', body: { reason: '  Sai mã dịch vụ ' } },
  ]);
});

test('AC-RATE-03-09: catalog, self-review and network failure each show their outcome', async ({
  page,
}) => {
  allow(page, 403, 409);
  problems.get(page)!.aborts = true;
  await grant(page, APPROVE);
  let call = 0;
  const calls = await serveReview(page, (_action, _body, route) => {
    call += 1;
    if (call === 1) return failure(409, 'SERVICE_NOT_IN_CATALOG');
    if (call === 2) return failure(403, 'SELF_REVIEW_FORBIDDEN');
    void route.abort('aborted');
    return null;
  });
  const reads = await mount(page, () => one(pending));
  await openVersion(page, VERSION_ID);
  const approve = page.getByRole('button', { name: 'Duyệt', exact: true });

  await approve.click();
  await expect(page.getByTestId('review-catalog')).toContainText('corr-409');
  // The 409 reads the version again; act again only once it has rendered (D12).
  await expect.poll(reads).toBe(2);
  await expect(approve).toBeEnabled();

  await approve.click();
  await expect(page.getByTestId('review-self')).toContainText('corr-403');
  await expect(approve).toBeEnabled();
  expect(reads()).toBe(2);

  await approve.click();
  await expect(page.getByTestId('review-unknown')).toContainText('Chưa rõ kết quả');
  await expect.poll(reads).toBe(3);
  await expect(approve).toBeEnabled();
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(calls.map((c) => c.action)).toEqual(['approve', 'approve', 'approve']);
});
