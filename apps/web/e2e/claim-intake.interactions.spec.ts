import { expect, test, type Page } from '@playwright/test';
import {
  allow,
  ok,
  ORIGIN,
  registerTrackingHarness,
  SECRET,
  serve,
  SHIPMENT,
  tracking,
} from './shipment-tracking-harness';

registerTrackingHarness();

const CLAIM = '00000000-0000-4000-8000-000000000004';
const FINDING = '00000000-0000-4000-8000-000000000005';
const NOW = '2026-12-03T01:00:00Z';
const trigger = (page: Page) => page.getByRole('button', { name: 'Mở hồ sơ khiếu nại' });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Mở hồ sơ khiếu nại' });
const success = (body: object, replayed = false) => ({
  status: 201,
  json: {
    data: { ...body, id: CLAIM, carrier_code: 'GHN', status: 'DRAFT', deadline_at: null },
    meta: { correlation_id: 'intake-1', replayed },
  },
});
const proof = {
  finding_id: FINDING,
  rule: { code: 'D2_FREIGHT', title: SECRET, description: SECRET },
  status: 'OPEN',
  amount_vnd: 1200,
  created_at: NOW,
  resolved_at: null,
  evidence: {
    metric: 'FEE_VND',
    expected: 200,
    observed: 1400,
    observed_source: 'SHIPMENT',
    statement_row: null,
  },
};
const reviewGrant = 'reconciliation:run_review_audit';
const submitGrant = 'claim:verify_submit';

for (const [name, permissions, capability] of [
  ['missing permission', [reviewGrant], true],
  ['disabled entitlement', [submitGrant], false],
  ['unknown entitlement', [submitGrant], null],
] as const) {
  test('hides intake for ' + name, async ({ page }) => {
    let commands = 0;
    await page.route(ORIGIN + '/api/v1/claims', (route) => {
      commands++;
      return route.abort();
    });
    await serve(page, () => ok(), { permissions: [...permissions], capability });
    await expect(page.getByTestId('tracking-code')).toBeVisible();
    await expect(trigger(page)).toHaveCount(0);
    expect(commands).toBe(0);
  });
}

test('uses only eligible shipment findings and retries a frozen financial command', async ({
  page,
}) => {
  allow(page, 503);
  const sent: Array<{ key: string | undefined; body: Record<string, unknown> }> = [];
  await page.route(ORIGIN + '/api/v1/shipments/' + SHIPMENT + '/findings', (route) =>
    route.fulfill({
      json: {
        data: {
          shipment_id: SHIPMENT,
          tracking_code: 'GHNLM8X2K9',
          order_code: 'DH12',
          carrier_code: 'GHN',
          finding_count: 2,
          findings_truncated: false,
          findings: [proof, { ...proof, finding_id: CLAIM, status: 'RESOLVED' }],
        },
        meta: { correlation_id: 'findings-1' },
      },
    })
  );
  await page.route(ORIGIN + '/api/v1/claims', (route) => {
    const req = route.request();
    const body = req.postDataJSON() as Record<string, unknown>;
    sent.push({ key: req.headers()['idempotency-key'], body });
    if (sent.length === 1)
      return route.fulfill({
        status: 503,
        json: {
          error: { code: 'INTERNAL_ERROR', message: SECRET },
          meta: { correlation_id: 'claim-retry' },
        },
      });
    const { discrepancy_id: _finding, note: _note, ...echo } = body;
    return route.fulfill(success(echo, true));
  });
  await page.route(ORIGIN + '/claims/cases/' + CLAIM, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Hồ sơ khiếu nại</h1>' })
  );
  await serve(page, () => ok(tracking({ current_status: 'DELIVERED' })), {
    permissions: [submitGrant, reviewGrant],
    capability: true,
  });
  await trigger(page).click();
  const form = sheet(page);
  await form.getByRole('radio', { name: 'Sai phí' }).check();
  const picker = form.getByLabel('Sai lệch của vận đơn');
  await expect(picker.getByRole('option', { name: /Chênh lệch cước vận chuyển/ })).toHaveCount(1);
  await expect(form.getByText(SECRET)).toHaveCount(0);
  await expect(form.getByText(FINDING, { exact: false })).toHaveCount(0);
  await picker.selectOption(FINDING);
  await form.getByLabel('Số tiền yêu cầu (đồng)').fill('1200');
  await form.getByLabel('Ghi chú (không bắt buộc)').fill('Điều chỉnh cước');
  await form.getByRole('button', { name: 'Lưu hồ sơ nháp' }).click();
  await expect(form.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(form.getByLabel('Số tiền yêu cầu (đồng)')).toBeDisabled();
  await expect(form.getByText('claim-retry', { exact: true })).toBeHidden();
  expect(sent[0]).toEqual({
    key: expect.stringMatching(/^[a-f0-9-]{36}$/),
    body: {
      shipment_id: SHIPMENT,
      claim_type: 'FEE',
      requested_amount_vnd: 1200,
      discrepancy_id: FINDING,
      note: 'Điều chỉnh cước',
    },
  });
  await form.getByRole('button', { name: 'Thử lại yêu cầu' }).click();
  await expect(page).toHaveURL(ORIGIN + '/claims/cases/' + CLAIM);
  expect(sent[1]).toEqual(sent[0]);
});

test('without finding access hides financial categories and refuses a mismatched success', async ({
  page,
}) => {
  await page.route(ORIGIN + '/api/v1/claims', (route) =>
    route.fulfill(success({ shipment_id: CLAIM, claim_type: 'LOST', requested_amount_vnd: 400 }))
  );
  await serve(page, () => ok(tracking({ current_status: 'LOST' })), {
    permissions: [submitGrant],
    capability: true,
  });
  await trigger(page).click();
  const form = sheet(page);
  await expect(form.getByRole('radio', { name: 'Sai phí' })).toHaveCount(0);
  await expect(form.getByRole('radio', { name: 'Sai COD' })).toHaveCount(0);
  await expect(form.getByText('Cần quyền xem sai lệch', { exact: false })).toBeVisible();
  await form.getByLabel('Số tiền yêu cầu (đồng)').fill('400');
  await form.getByRole('button', { name: 'Lưu hồ sơ nháp' }).click();
  await expect(form.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(page).toHaveURL(ORIGIN + '/');
});

for (const [status, selected] of [
  ['DAMAGED', 'Hư hỏng'],
  ['LOST', 'Thất lạc'],
  ['DELIVERED', null],
] as const) {
  test('intake category follows the tracked status: ' + status, async ({ page }) => {
    await serve(page, () => ok(tracking({ current_status: status })), {
      permissions: [submitGrant],
      capability: true,
    });
    await trigger(page).click();
    const form = sheet(page);
    const save = form.getByRole('button', { name: 'Lưu hồ sơ nháp' });
    if (selected) {
      await expect(form.getByRole('radio', { name: selected })).toBeChecked();
    } else {
      await expect(form.getByRole('radio', { checked: true })).toHaveCount(0);
      await form.getByLabel('Số tiền yêu cầu (đồng)').fill('400');
      await expect(save).toBeDisabled();
      await form.getByRole('radio', { name: 'Hư hỏng' }).check();
      await expect(save).toBeEnabled();
    }
  });
}
