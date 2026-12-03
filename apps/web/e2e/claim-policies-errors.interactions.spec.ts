import { test, expect } from '@playwright/test';
import {
  ORIGIN,
  LIST,
  SECRET,
  allow,
  failure,
  list,
  policy,
  registerClaimsHarness,
  serve,
} from './claim-policies-harness';

registerClaimsHarness();

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;

test('403 is a dedicated forbidden state with the correlation id and no server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'));
  const panel = page.getByTestId('state-forbidden');
  await expect(panel).toContainText('chưa được cấp quyền xem biểu giá');
  await expect(panel).toContainText('corr-403');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(page.getByTestId('policy-table')).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Về bảng điều khiển' })).toHaveAttribute(
    'href',
    '/'
  );
});

test('401 SESSION_INVALID drops the stored session and keeps its correlation id', async ({
  page,
}) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'));
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  await expect(page.getByTestId('signed-out')).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/');
});

test('503 without meta shows the header correlation id; retry loads the list', async ({ page }) => {
  allow(page, 503);
  let calls = 0;
  await serve(page, () => {
    calls += 1;
    if (calls > 1) return list([policy(1)]);
    return {
      ...failure(503, 'SERVICE_UNAVAILABLE', false),
      headers: { 'x-correlation-id': 'hdr-1' },
    };
  });
  const panel = page.getByTestId('state-error');
  await expect(panel).toContainText('Chưa tải được chính sách khiếu nại');
  await expect(panel).toContainText('hdr-1');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('policy-table')).toBeVisible();
  expect(calls).toBe(2);
});

test('500 with no correlation anywhere shows a client request id', async ({ page }) => {
  allow(page, 500);
  await serve(page, () => failure(500, 'INTERNAL_ERROR', false));
  await expect(page.getByTestId('state-error').locator('code')).toHaveText(UUID);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

const envelope = (item: object) => ({
  data: [item],
  meta: { correlation_id: 'c', page: 1, page_size: 50 },
});
const withoutNote = ({ review_note: _omitted, ...rest }: ReturnType<typeof policy>) => rest;

for (const [name, body] of [
  [
    'an unknown status',
    { data: [{ ...policy(1), status: 'ACTIVE' }], meta: { page: 1, page_size: 50 } },
  ],
  ['a page mismatch', { data: [policy(1)], meta: { correlation_id: 'c', page: 2, page_size: 50 } }],
  ['a missing data array', { meta: { correlation_id: 'c', page: 1, page_size: 50 } }],
  ['an unknown policy field', envelope({ ...policy(1), approved_by: null })],
  ['a malformed reviewed_at', envelope(policy(1, { reviewed_at: '2026-02-30T00:00:00Z' }))],
  ['a 501-character review_note', envelope(policy(1, { review_note: 'x'.repeat(501) }))],
  ['a missing review_note', envelope(withoutNote(policy(1)))],
] as const) {
  test(`a 200 envelope with ${name} is an error, never partial data`, async ({ page }) => {
    await serve(page, () => ({ json: body }));
    await expect(page.getByTestId('state-error')).toBeVisible();
    await expect(page.getByTestId('policy-table')).toHaveCount(0);
  });
}

test('400 offers clearing the filters and reloads without them', async ({ page }) => {
  allow(page, 400);
  const seen = await serve(page, (url) =>
    url.searchParams.has('carrier_code') ? failure(400, 'VALIDATION_ERROR') : list([policy(1)])
  );
  await expect(page.getByTestId('policy-table')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('JT');
  const panel = page.getByTestId('state-validation');
  await expect(panel).toContainText('Bộ lọc không hợp lệ');
  await expect(panel).toContainText('corr-400');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Xoá bộ lọc và tải lại' }).click();
  await expect(page.getByTestId('policy-table')).toBeVisible();
  expect(seen.at(-1)?.searchParams.has('carrier_code')).toBe(false);
  expect(new URL(seen[0].href).origin).toBe(ORIGIN);
  expect(seen[0].pathname).toBe(LIST);
});
