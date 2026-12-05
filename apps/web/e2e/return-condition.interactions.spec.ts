import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ReturnConditionRecord } from '@shipde/contracts';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const CHECK_ID = '11111111-2222-4333-8444-555555555555';
const RECEIPT_ID = '22222222-3333-4444-8555-666666666666';
const SHIP_ID = '33333333-4444-4555-8666-777777777777';
const USER_A = '44444444-5555-4666-8777-888888888888';

const options = {
  list: `/api/v1/returns/scans/${RECEIPT_ID}/condition*`,
  at: `/returns/scans/${RECEIPT_ID}/condition`,
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ReturnConditionScreen } from './src/features/return-condition/ReturnConditionScreen';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ReturnConditionScreen receiptId="${RECEIPT_ID}" /></AppShell></AuthProvider>);
  };
`);

function recorded(over: Partial<ReturnConditionRecord> = {}): ReturnConditionRecord {
  return {
    checklist: {
      id: CHECK_ID,
      receipt_id: RECEIPT_ID,
      shipment_id: SHIP_ID,
      waybill: 'GHN123456',
      package: 'INTACT',
      seal: 'INTACT',
      item: 'MATCHES',
      damage: 'NONE',
      quantity: { received: 2, expected: 2, result: 'MATCH' },
      outcome: 'OK',
      issues: [],
      checked_at: '2026-12-05T10:00:00.000Z',
      checked_by: USER_A,
    },
    revision: 1,
    corrected_at: null,
    corrected_by: null,
    corrections: [],
    ...over,
  };
}

test('shows initial 5-question form on CONDITION_NOT_RECORDED, submits and renders result', async ({
  page,
}) => {
  allow(page, 404);
  let saved = false;
  const posts: { body: unknown; key: string | undefined }[] = [];

  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'POST') {
        saved = true;
        posts.push({
          body: route.request().postDataJSON(),
          key: route.request().headers()['idempotency-key'],
        });
        return {
          status: 201,
          json: { data: recorded().checklist, meta: { correlation_id: 'cond-saved' } },
        };
      }
      if (!saved) return failure(404, 'CONDITION_NOT_RECORDED');
      return { status: 200, json: { data: recorded(), meta: { correlation_id: 'cond-ok' } } };
    },
    options
  );

  await expect(page.getByRole('button', { name: 'Lưu biên bản kiểm hàng' })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Số lượng thực nhận').fill('2');
  await page.getByRole('button', { name: 'Lưu biên bản kiểm hàng' }).click();

  await expect(page.getByTestId('condition-outcome-badge')).toHaveText('Đạt chuẩn (OK)');
  expect(posts.length).toBe(1);
  expect(posts[0].body).toEqual({
    package: 'INTACT',
    seal: 'INTACT',
    item: 'MATCHES',
    received_quantity: 2,
    damage: 'NONE',
  });
  expect(posts[0].key?.length).toBeGreaterThanOrEqual(16);
});

test('shows second-person warning on 403 SECOND_PERSON_REQUIRED during correction', async ({
  page,
}) => {
  allow(page, 403);
  await serve(
    page,
    (url, route) => {
      if (route.request().method() === 'POST' && url.pathname.endsWith('/corrections')) {
        return failure(403, 'SECOND_PERSON_REQUIRED');
      }
      return { status: 200, json: { data: recorded(), meta: { correlation_id: 'cond-ok' } } };
    },
    options
  );

  await page.getByRole('button', { name: 'Hiệu chỉnh (người thứ hai)' }).click();
  await page.getByLabel('Mức độ hư hại hàng hóa').selectOption('MINOR');
  await page.getByRole('button', { name: 'Lưu hiệu chỉnh' }).click();

  const warn = page.getByTestId('condition-feedback-warn');
  await expect(warn).toContainText('nhân sự khác');
  await expect(warn).not.toContainText(SECRET);
});

test('404 RESOURCE_NOT_FOUND renders not-found panel', async ({ page }) => {
  allow(page, 404);
  await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), options);
  await expect(page.getByTestId('state-not-found')).toBeVisible();
  await expect(page.getByText('corr-404')).toBeVisible();
});

test('403 on load shows forbidden panel and 401 ends session', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
});

test('401 on load ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});
