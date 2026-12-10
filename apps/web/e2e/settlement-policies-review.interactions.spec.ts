import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import {
  AUTHOR_ID,
  ME,
  SECRET,
  SUBMITTER_ID,
  allow,
  failure,
  grant,
  list,
  one,
  openTechnicalReference,
  policy,
  problems,
  registerSettlementHarness,
  serve,
  serveReview,
} from './settlement-policies-harness';

registerSettlementHarness();

const AUTHOR = 'reconciliation:author_rate_policy';
const APPROVE = 'reconciliation:approve_rate_policy';
const draft = policy(1);
const pending = policy(2, {
  status: 'PENDING_REVIEW',
  submitted_by: SUBMITTER_ID,
  submitted_at: '2026-12-02T04:00:00Z',
});
const reviewed = { reviewed_by: ME, reviewed_at: '2026-12-02T05:00:00Z' };

/** Serves `first`, then `after` for every later list read; returns the read count. */
async function serveTwice(page: Page, first: ReturnType<typeof policy>[], after = first) {
  let reads = 0;
  await serve(page, () => {
    reads += 1;
    return list(reads === 1 ? first : after, 1, `corr-list-${reads}`);
  });
  return () => reads;
}

test('AC-SET-01-18: the author submits a draft; one POST, list reloaded with the stored status', async ({
  page,
}) => {
  await page.evaluate((id) => {
    localStorage.setItem('shipde_user', JSON.stringify({ id, full_name: 'Tác giả' }));
  }, AUTHOR_ID);
  await grant(page, AUTHOR);
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const submitted = { ...draft, status: 'PENDING_REVIEW' as const, submitted_by: AUTHOR_ID };
  const calls = await serveReview(page, async () => {
    await held;
    return one({ ...submitted, submitted_at: '2026-12-02T04:00:00Z' });
  });
  const reads = await serveTwice(
    page,
    [draft],
    [{ ...submitted, submitted_at: '2026-12-02T04:00:00Z' }]
  );
  const submit = page.getByRole('button', { name: 'Gửi duyệt v1' });
  await expect(submit).toBeEnabled();
  await submit.click();
  // In flight: every action is disabled, so a second click sends nothing.
  await expect(submit).toBeDisabled();
  await submit.click({ force: true });
  release();
  await openTechnicalReference(page.getByTestId('review-done'), 'corr-review');
  await expect(page.getByTestId(`policy-row-${draft.id}`)).toContainText('Chờ duyệt');
  expect(calls).toEqual([{ id: draft.id, action: 'submit', body: {} }]);
  expect(reads()).toBe(2);
  // The author of a pending version is told why there is no approve or reject.
  await expect(page.getByRole('button', { name: /^Duyệt/ })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-SET-01-18: a different approver approves; author and submitter get a note instead', async ({
  page,
}) => {
  await grant(page, APPROVE);
  const calls = await serveReview(page, () => one({ ...pending, status: 'APPROVED', ...reviewed }));
  const reads = await serveTwice(
    page,
    [pending, draft],
    [{ ...pending, status: 'APPROVED', ...reviewed }, draft]
  );
  // Approve grant only: no submit on the draft.
  await expect(page.getByRole('button', { name: 'Duyệt v2' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Gửi duyệt/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Duyệt v2' }).click();
  await expect(page.getByTestId(`policy-row-${pending.id}`)).toContainText('Đã duyệt');
  expect(calls).toEqual([{ id: pending.id, action: 'approve', body: {} }]);
  expect(reads()).toBe(2);
});

test('AC-SET-01-18: the submitter sees no review buttons, only the self-review note', async ({
  page,
}) => {
  await page.evaluate((id) => {
    localStorage.setItem('shipde_user', JSON.stringify({ id, full_name: 'Người gửi' }));
  }, SUBMITTER_ID);
  await grant(page, AUTHOR, APPROVE);
  await serve(page, () => list([pending]));
  await expect(page.getByTestId(`policy-actions-${pending.id}`)).toContainText(
    'không thể tự duyệt'
  );
  await expect(page.getByRole('button', { name: /Duyệt|Từ chối/ })).toHaveCount(0);
});

test('AC-SET-01-19: reject checks the reason in the browser, then sends it untrimmed', async ({
  page,
}) => {
  await grant(page, APPROVE);
  const rejected = {
    ...pending,
    status: 'REJECTED' as const,
    ...reviewed,
    review_note: '  Sai phụ lục ',
  };
  const calls = await serveReview(page, () => one(rejected));
  await serveTwice(page, [pending], [rejected]);
  await page.getByRole('button', { name: 'Từ chối v2' }).click();
  const reason = page.getByLabel('Lý do từ chối v2');
  const confirm = page.getByRole('button', { name: 'Xác nhận từ chối' });
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Hãy nhập lý do');
  await reason.fill('x'.repeat(501));
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('tối đa 500');
  await expect(reason).toHaveAttribute('aria-invalid', 'true');
  expect(calls).toEqual([]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await reason.fill('  Sai phụ lục ');
  await confirm.click();
  await expect(page.getByTestId(`policy-row-${pending.id}`)).toContainText('Bị từ chối');
  expect(calls).toEqual([{ id: pending.id, action: 'reject', body: { reason: '  Sai phụ lục ' } }]);
});

test('AC-SET-01-19: overlap, self-review and network failure each show their outcome', async ({
  page,
}) => {
  allow(page, 403, 409);
  problems.get(page)!.aborts = true;
  await grant(page, APPROVE);
  let call = 0;
  const calls = await serveReview(page, (_action, _body, route) => {
    call += 1;
    if (call === 1) return failure(409, 'EFFECTIVE_RANGE_OVERLAP');
    if (call === 2) return failure(403, 'SELF_REVIEW_FORBIDDEN');
    void route.abort('aborted');
    return null;
  });
  const reads = await serveTwice(page, [pending]);
  const approve = page.getByRole('button', { name: 'Duyệt v2' });

  await approve.click();
  await openTechnicalReference(page.getByTestId('review-overlap'), 'corr-409');
  // The overlap answer reloads the list; act again only once it has rendered (D17).
  await expect.poll(reads).toBe(2);
  await expect(approve).toBeEnabled();

  await approve.click();
  await openTechnicalReference(page.getByTestId('review-self'), 'corr-403');
  await expect(approve).toBeEnabled();
  expect(reads()).toBe(2);

  await approve.click();
  await expect(page.getByTestId('review-unknown')).toContainText('Chưa rõ kết quả');
  await expect.poll(reads).toBe(3);
  await expect(approve).toBeEnabled();
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(calls.map((c) => c.action)).toEqual(['approve', 'approve', 'approve']);
});
