import { test, expect } from '@playwright/test';
import {
  CASES,
  allow,
  detail,
  failure,
  grant,
  hold,
  installHarness,
  listBody,
  lists,
  loadReturn,
  mount,
  opens,
  queue,
  reply,
  signIn,
  stub,
} from './return-issue-fixtures';

// FEAT-RET-06 Slice B (failures, access and session). Stubbed transport only; see
// return-issue-fixtures.ts. Every step waits for the previous answer on screen before it acts.
installHarness();

test('list answers 404, 403, off-contract and 5xx each settle; the retry loads the list', async ({
  page,
}) => {
  allow(page, `404 ${CASES}`, `403 ${CASES}`, `503 ${CASES}`);
  stub.list = queue(
    (route) => reply(route, 404, failure('RETURN_NOT_FOUND'), { 'x-correlation-id': 'corr-404' }),
    (route) => reply(route, 403, failure('SCOPE_FORBIDDEN'), { 'x-correlation-id': 'corr-403' }),
    (route) => reply(route, 200, listBody([detail()], { extra: 1 })),
    (route) => reply(route, 503, failure('UNAVAILABLE', true), { 'x-correlation-id': 'corr-503' }),
    (route) => reply(route, 200, listBody([detail()]))
  );
  const error = page.getByTestId('issue-list-error');
  await loadReturn(page);
  await expect(error).toContainText('Không tìm thấy hồ sơ hàng hoàn này');
  await expect(error).toContainText('corr-404');
  await loadReturn(page);
  await expect(page.getByTestId('state-forbidden')).toContainText('corr-403');
  await loadReturn(page);
  await expect(error).toContainText('Chưa nhận được kết quả hợp lệ từ máy chủ.');
  await expect(error).toContainText('corr-list');
  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(error).toContainText('corr-503');
  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(page.getByTestId('issue-cases')).toContainText('GHN123456');
  expect(lists()).toHaveLength(5);
  // No open control appears before a list is loaded, so nothing was opened.
  expect(opens()).toHaveLength(0);
});

test('each known 409 is explained, an unknown one is generic, 400 and 413 settle', async ({
  page,
}) => {
  allow(page, `409 ${CASES}`, `400 ${CASES}`, `413 ${CASES}`);
  const cases: [number, unknown, string, string][] = [
    [
      409,
      failure('RETURN_NOT_RECEIVED'),
      'chưa được xác nhận nhận về kho',
      'corr-RETURN_NOT_RECEIVED',
    ],
    [409, failure('WAYBILL_MISSING'), 'chưa có mã vận đơn', 'corr-WAYBILL_MISSING'],
    [409, failure('EVIDENCE_REQUIRED'), 'Chưa có ảnh bằng chứng nào', 'corr-EVIDENCE_REQUIRED'],
    [
      409,
      failure('ISSUE_CASE_CONFLICT', true),
      'vừa mở trường hợp này',
      'corr-ISSUE_CASE_CONFLICT',
    ],
    [409, failure('SOMETHING_NEW'), 'Không mở được trường hợp (409)', 'corr-SOMETHING_NEW'],
    [400, failure('UNKNOWN_FIELD'), 'Máy chủ từ chối yêu cầu', 'corr-400'],
    [413, failure('PAYLOAD_TOO_LARGE'), 'Máy chủ từ chối yêu cầu', 'corr-413'],
  ];
  stub.open = queue(
    ...cases.map(
      ([status, body, , id]) =>
        (route: Parameters<typeof reply>[0]) =>
          reply(route, status, body, { 'x-correlation-id': id })
    )
  );
  await loadReturn(page);
  await expect(page.getByTestId('issue-empty')).toBeVisible();
  const error = page.getByTestId('issue-open-error');
  for (const [, , text, id] of cases) {
    await page.getByTestId('issue-open').click();
    await expect(error).toContainText(text);
    await expect(error).toContainText(id);
    await expect(page.getByTestId('issue-open')).toHaveText('Mở trường hợp');
  }
  await expect(page.getByTestId('issue-uncertain')).toHaveCount(0);
  expect(opens()).toHaveLength(cases.length);
  expect(lists()).toHaveLength(1);
});

test('without the permission the step is forbidden and sends nothing', async ({ page }) => {
  stub.access = grant(['shipment:read']);
  await mount(page);
  await expect(page.getByTestId('state-forbidden')).toContainText(
    'cần quyền nhận hàng hoàn hoặc cấu hình cửa hàng'
  );
  await expect(page.getByTestId('issue-panel')).toHaveCount(0);
  expect(stub.sent).toHaveLength(0);
});

test('a 401 signs out and shows nothing from the answer', async ({ page }) => {
  allow(page, `401 ${CASES}`);
  stub.list = (route) => reply(route, 401, failure('UNAUTHENTICATED'));
  await loadReturn(page);
  await expect(page.getByTestId('issue-panel')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('an answer after the stored session changed is dropped as "session changed"', async ({
  page,
}) => {
  const release = hold('list');
  await loadReturn(page);
  await expect.poll(() => lists().length).toBe(1);
  await signIn(page, 'other-tab');
  release((route) => reply(route, 200, listBody([detail()])));
  await expect(page.getByTestId('issue-list-error')).toContainText(
    'Phiên đăng nhập đã thay đổi ở thẻ khác'
  );
  await expect(page.getByTestId('issue-cases')).toHaveCount(0);
});
