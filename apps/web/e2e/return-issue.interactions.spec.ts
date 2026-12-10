import { test, expect, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { contractErrors } from './openapi-response';
import {
  CASES,
  CASE_ID,
  RETURN_ID,
  SHA,
  allow,
  caseBody,
  detail,
  failure,
  hold,
  installHarness,
  listBody,
  lists,
  loadReturn,
  opens,
  queue,
  reply,
  stub,
} from './return-issue-fixtures';

// FEAT-RET-06 Slice B (view and open). Stubbed transport only; see return-issue-fixtures.ts.
// Every step waits for the previous answer on screen before it acts.
installHarness();

test('the stubbed answers are the published ones', () => {
  expect(contractErrors('listReturnIssueCases', 200, listBody())).toEqual([]);
  expect(contractErrors('listReturnIssueCases', 200, listBody([]))).toEqual([]);
  expect(contractErrors('openReturnIssueCase', 201, caseBody())).toEqual([]);
  const replay = caseBody({ issue_type: 'MISSING_ITEM', evidence_attachment_ids: [] });
  expect(contractErrors('openReturnIssueCase', 200, replay)).toEqual([]);
  expect(contractErrors('openReturnIssueCase', 409, failure('EVIDENCE_REQUIRED'))).toEqual([]);
});

test('views a return, opens DAMAGED once while clicks are ignored, then shows the new case', async ({
  page,
}) => {
  await expect(page.getByTestId('issue-panel')).toBeVisible();
  const axe = await new AxeBuilder({ page }).include('[data-testid="issue-panel"]').analyze();
  expect(axe.violations).toEqual([]);
  // D12, D20: a waybill or a return UUID is sent; a value with a space is neither and sends nothing.
  await loadReturn(page, 'GHN 123456');
  await expect(
    page.getByText(
      'Nhập mã vận đơn (không có khoảng trắng, tối đa 128 ký tự) hoặc mã hồ sơ hợp lệ. Chưa gửi yêu cầu nào.'
    )
  ).toBeVisible();
  expect(stub.sent).toHaveLength(0);

  stub.list = queue(
    (route) => reply(route, 200, listBody([])),
    (route) => reply(route, 200, listBody([detail()]))
  );
  await loadReturn(page);
  await expect(page.getByTestId('issue-empty')).toBeVisible();
  expect(lists()[0].auth).toMatch(/^Bearer e30\./);

  await page.getByLabel('Hàng hư hỏng').check();
  const release = hold('open');
  await page.getByTestId('issue-open').click();
  await expect(page.getByTestId('issue-open')).toHaveText('Đang gửi…');
  await expect.poll(() => opens().length).toBe(1);
  await page.getByTestId('issue-open').click({ force: true });
  await page.getByTestId('issue-open').press('Enter');
  expect(opens()).toHaveLength(1);
  expect(opens()[0]).toMatchObject({ path: CASES, body: { issue_type: 'DAMAGED' } });
  expect(Object.keys(opens()[0].body as object)).toEqual(['issue_type']);

  release((route) => reply(route, 201, caseBody()));
  const done = page.getByTestId('issue-done');
  await expect(done).toContainText('Đã mở trường hợp "Hàng hư hỏng"');
  await expect(done).toContainText('corr-open');
  const cases = page.getByTestId('issue-cases');
  await expect(cases).toContainText('GHN123456');
  await expect(cases.getByText(CASE_ID, { exact: true })).toBeHidden();
  await cases.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(cases.getByText(CASE_ID, { exact: true })).toBeVisible();
  await expect(cases).toContainText(SHA);
  await expect(cases).toContainText(CASE_ID);
  expect(lists()).toHaveLength(2);
  await done.getByRole('button', { name: 'Đã hiểu' }).click();
  await expect(done).toHaveCount(0);
  expect(opens()).toHaveLength(1);
});

test('200 says the case already existed and opens no second discrepancy', async ({ page }) => {
  stub.list = (route) => reply(route, 200, listBody([detail('MISSING_ITEM')]));
  stub.open = (route) =>
    reply(route, 200, caseBody({ issue_type: 'MISSING_ITEM', evidence_attachment_ids: [] }));
  await loadReturn(page);
  await expect(page.getByTestId('issue-cases')).toContainText('Thiếu hàng');
  await page.getByLabel('Thiếu hàng').check();
  await page.getByTestId('issue-open').click();
  await expect(page.getByTestId('issue-done')).toContainText(
    'Trường hợp "Thiếu hàng" đã có từ trước; không mở thêm chênh lệch.'
  );
  expect(opens().map((entry) => entry.body)).toEqual([{ issue_type: 'MISSING_ITEM' }]);
});

test('a lost or off-contract answer freezes the command and the resend sends exactly it', async ({
  page,
}) => {
  allow(page, `503 ${CASES}`);
  const bad = (over: Record<string, unknown>, id: string) => ({
    ...caseBody(over),
    meta: { correlation_id: id },
  });
  const answers: ((route: Route) => Promise<void>)[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 503, failure('UNAVAILABLE', true), { 'x-correlation-id': 'corr-503' }),
    (route) => reply(route, 201, bad({ extra: 1 }, 'corr-extra')),
    (route) => reply(route, 201, bad({ issue_type: 'WRONG_ITEM' }, 'corr-type')),
    (route) => reply(route, 201, bad({ evidence_attachment_ids: [] }, 'corr-no-evidence')),
    (route) => reply(route, 201, caseBody()),
  ];
  stub.open = queue(...answers);
  stub.list = (route) => reply(route, 200, listBody([]));
  await loadReturn(page);
  await expect(page.getByTestId('issue-empty')).toBeVisible();
  await page.getByTestId('issue-open').click();
  const uncertain = page.getByTestId('issue-uncertain');
  await expect(uncertain).toContainText('Chưa rõ trường hợp đã được mở hay chưa');
  await expect(page.getByLabel('Sai hàng')).toBeDisabled();
  const resend = page.getByRole('button', { name: 'Gửi lại đúng yêu cầu này' });
  for (const lookup of ['corr-503', 'corr-extra', 'corr-type', 'corr-no-evidence']) {
    await resend.click();
    await expect(uncertain).toContainText(lookup);
    await expect(resend).toBeVisible();
  }
  await resend.click();
  await expect(page.getByTestId('issue-done')).toContainText('Đã mở trường hợp "Hàng hư hỏng"');
  await expect(uncertain).toHaveCount(0);
  expect(opens()).toHaveLength(answers.length);
  expect(new Set(opens().map((entry) => `${entry.path} ${JSON.stringify(entry.body)}`))).toEqual(
    new Set([`${CASES} {"issue_type":"DAMAGED"}`])
  );
});

test('event audit 08/12: a repeated "Xem trường hợp" for the same return sends one read', async ({
  page,
}) => {
  const release = hold('list');
  await page.getByTestId('issue-return-id').fill(RETURN_ID);
  await page.getByTestId('issue-load').evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await page.getByTestId('issue-return-id').press('Enter');
  await expect.poll(() => lists().length).toBe(1);
  release((route) => reply(route, 200, listBody([])));
  await expect(page.getByTestId('issue-empty')).toBeVisible();
  expect(lists()).toHaveLength(1);
});
