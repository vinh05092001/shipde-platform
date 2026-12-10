import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  SECRET,
  allow,
  failure,
  grant,
  list,
  openTechnicalReference,
  policy,
  registerSettlementHarness,
  serve,
  serveNames,
} from './settlement-policies-harness';

registerSettlementHarness();

// FEAT-SET-01 Slice B2 (D18-D20): create-draft form, account names and the account filter. Each
// step waits for the previous answer to render (D17).
const AUTHOR = 'reconciliation:author_rate_policy';
const NAMED = [
  { id: ACCOUNT_A, carrier_code: 'GHN', alias: 'Kho Hà Nội' },
  { id: ACCOUNT_B, carrier_code: 'GHTK', alias: 'Kho Sài Gòn' },
];
const SENT = {
  carrier_account_id: ACCOUNT_A,
  eligibility_days_after_delivery: 2,
  batch_weekdays: [1, 5],
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 1,
  holidays: ['2026-12-25'],
  source_reference: 'Hợp đồng GHN 2026, Phụ lục 4',
  effective_from: '2026-12-01',
  effective_to: null,
};
const created = policy(3, { batch_weekdays: [1, 5], source_reference: SENT.source_reference });

/** Serves list reads and creates; `create` answers each POST. Returns reads and POST bodies. */
async function serveAll(page: Page, create: () => unknown) {
  const posts: unknown[] = [];
  let reads = 0;
  await serve(page, (_url, route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      return create();
    }
    reads += 1;
    return list([policy(1)], 1, `corr-list-${reads}`);
  });
  return { posts, reads: () => reads };
}

async function fill(page: Page) {
  const form = page.getByTestId('create-form');
  await form.getByLabel('Tài khoản hãng').selectOption(ACCOUNT_A);
  await form.getByLabel('Đủ điều kiện sau giao (ngày)').fill('2');
  await form.getByLabel('Chuyển tiền sau chốt (ngày làm việc)').fill('1');
  await form.getByLabel('Thứ 6').check();
  await form.getByLabel('Thứ 2').check();
  await form.getByLabel('Giờ chốt phiên (giờ Việt Nam)').fill('17:00');
  await form.getByLabel('Ngày nghỉ (tối đa 60)').fill('2026-12-25');
  await form.getByRole('button', { name: 'Thêm ngày nghỉ' }).click();
  await form
    .getByLabel('Nguồn hợp đồng (tối đa 512 ký tự)')
    .fill('  Hợp đồng GHN 2026, Phụ lục 4 ');
  await form.getByLabel('Hiệu lực từ ngày').fill('2026-12-01');
}

test('AC-SET-01-20: an author creates a draft with one POST and the list reloads', async ({
  page,
}) => {
  await grant(page, AUTHOR);
  await serveNames(page, NAMED);
  const seen = await serveAll(page, () => ({
    status: 201,
    json: { data: created, meta: { correlation_id: 'corr-created' } },
  }));
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toBeVisible();
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click();
  await fill(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await page.getByTestId('create-form').getByRole('button', { name: 'Tạo bản nháp' }).dblclick();
  await expect(page.getByTestId('create-created')).toContainText('v3');
  await openTechnicalReference(page.getByTestId('create-created'), 'corr-created');
  await expect(page.getByTestId('create-form')).toHaveCount(0);
  expect(seen.posts).toEqual([SENT]);
  await expect.poll(seen.reads).toBe(2);
});

test('AC-SET-01-21: invalid values are stopped in the browser with no request', async ({
  page,
}) => {
  allow(page, 503);
  await grant(page, AUTHOR);
  await serveNames(page, [], failure(503, 'SERVICE_UNAVAILABLE'));
  const seen = await serveAll(page, () => undefined);
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toBeVisible();
  await openTechnicalReference(page.getByTestId('account-names-failed'), 'corr-503');
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click();
  const form = page.getByTestId('create-form');
  // Names did not load: manual account entry remains available with a clear reason.
  const pickerNote = form.getByTestId('account-picker-failed');
  await expect(pickerNote).toContainText('Nhập mã tài khoản hãng bên dưới.');
  await expect(pickerNote).not.toContainText('UUID');
  await openTechnicalReference(pickerNote, 'corr-503');
  await form.getByLabel('Tài khoản hãng').fill('GHN-1');
  await form.getByLabel('Đủ điều kiện sau giao (ngày)').fill('91');
  await form.getByRole('button', { name: 'Tạo bản nháp' }).click();
  await expect(page.getByTestId('create-problems')).toBeVisible();
  await expect(form.getByLabel('Đủ điều kiện sau giao (ngày)')).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  await expect(form.getByText('Chọn ít nhất một ngày chốt phiên.')).toBeVisible();
  expect(seen.posts).toEqual([]);
});

test('AC-SET-01-21: 400 marks the field, an unknown outcome keeps values, 403 locks', async ({
  page,
}) => {
  await grant(page, AUTHOR);
  await serveNames(page, NAMED);
  allow(page, 400, 403, 503);
  const answers = [
    failure(400, 'VALIDATION_ERROR'),
    failure(503, 'SERVICE_UNAVAILABLE'),
    failure(403, 'FORBIDDEN'),
  ];
  (answers[0].json.error as Record<string, unknown>).fields = [
    { field: 'batch_cutoff_time', code: 'INVALID_VALUE', message: SECRET },
  ];
  const seen = await serveAll(page, () => answers.shift());
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toBeVisible();
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click();
  await fill(page);
  const form = page.getByTestId('create-form');
  const send = form.getByRole('button', { name: 'Tạo bản nháp' });
  await send.click();
  await expect(form.getByLabel('Giờ chốt phiên (giờ Việt Nam)')).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  await openTechnicalReference(page.getByTestId('create-problems'), 'corr-400');
  await send.click();
  await openTechnicalReference(page.getByTestId('create-unknown'), 'corr-503');
  await expect(form.getByLabel('Nguồn hợp đồng (tối đa 512 ký tự)')).toHaveValue(
    '  Hợp đồng GHN 2026, Phụ lục 4 '
  );
  await expect.poll(seen.reads).toBe(2);
  await send.click();
  await openTechnicalReference(page.getByTestId('create-forbidden'), 'corr-403');
  await expect(page.getByTestId('create-form')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(seen.posts).toHaveLength(3);
});

test('AC-SET-01-20: a viewer without the author grant sees no create button', async ({ page }) => {
  await serveAll(page, () => undefined);
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toHaveCount(0);
});

test('AC-SET-01-22: names caption the groups and the filter reads one account', async ({
  page,
}) => {
  await serveNames(page, NAMED);
  const seen = await serve(page, (url) =>
    list(
      url.searchParams.get('carrier_account_id') === ACCOUNT_B
        ? [policy(5, { carrier_account_id: ACCOUNT_B })]
        : [policy(1), policy(2, { carrier_account_id: ACCOUNT_B })]
    )
  );
  await expect(page.getByTestId(`account-${ACCOUNT_A}`)).toContainText('GHN · Kho Hà Nội');
  await expect(page.getByTestId(`account-${ACCOUNT_B}`)).toContainText('GHTK · Kho Sài Gòn');
  await page.locator('#settlement-account-filter').selectOption(ACCOUNT_B);
  await expect(page.getByTestId(`policy-row-${policy(5).id}`)).toBeVisible();
  await expect(page.getByTestId(`account-${ACCOUNT_A}`)).toHaveCount(0);
  expect(seen.at(-1)?.searchParams.get('carrier_account_id')).toBe(ACCOUNT_B);
  expect(seen.at(-1)?.searchParams.get('page')).toBe('1');
  await page.locator('#settlement-account-filter').selectOption('');
  await expect(page.getByTestId(`policy-row-${policy(1).id}`)).toBeVisible();
  expect(seen.at(-1)?.searchParams.has('carrier_account_id')).toBe(false);
});

test('AC-SET-01-22: forbidden names keep masked references and never block the list', async ({
  page,
}) => {
  allow(page, 403);
  await serveNames(page, [], failure(403, 'FORBIDDEN'));
  await serve(page, () => list([policy(1)]));
  const unnamed = page.getByTestId(`account-${ACCOUNT_A}`);
  await expect(unnamed).toContainText('Chưa có tên · …aaaaaa');
  await expect(unnamed).not.toContainText(ACCOUNT_A);
  await expect(page.getByTestId('account-name')).toHaveCount(0);
  await expect(page.getByTestId('account-names-failed')).toContainText('không có quyền');
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('AC-SET-01-20: the mobile schedule table is reachable by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await grant(page, AUTHOR);
  await serveNames(page, NAMED);
  await serveAll(page, () => ({ json: { data: created } }));

  const tableRegion = page.getByRole('region', { name: /Tài khoản hãng .*Kho Hà Nội/ });
  await expect(tableRegion.getByRole('table')).toBeVisible();
  const row = tableRegion.getByTestId(`policy-row-${policy(1).id}`);
  await expect(row).toHaveClass(/\bgrid\b/);
  await expect(row.getByRole('button', { name: 'Xem chi tiết v1' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Tài khoản hãng', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(tableRegion).toBeFocused();
});
