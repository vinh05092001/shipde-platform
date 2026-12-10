import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ReturnCustody, ReturnCustodyEvent } from '@shipde/contracts';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const RET_ID = '11111111-2222-4333-8444-555555555555';
const USER_A = '22222222-3333-4444-8555-666666666666';
const USER_B = '33333333-4444-4555-8666-777777777777';

const options = {
  list: `/api/v1/returns/${RET_ID}/custody*`,
  at: `/returns/${RET_ID}/custody`,
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ReturnCustodyScreen } from './src/features/return-custody/ReturnCustodyScreen';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ReturnCustodyScreen returnId="${RET_ID}" /></AppShell></AuthProvider>);
  };
`);

function makeEvent(seq: number, type: 'HANDOVER' | 'ACCESS'): ReturnCustodyEvent {
  return {
    seq,
    event_type: type,
    actor_user_id: USER_A,
    from_user_id: type === 'HANDOVER' && seq > 1 ? USER_A : null,
    to_user_id: type === 'HANDOVER' ? USER_B : null,
    occurred_at: '2026-12-05T09:00:00.000Z',
    prev_hash: seq === 1 ? null : `prevhash0000${seq - 1}`,
    event_hash: `eventhash000${seq}`,
  };
}

function custodyReply(
  data: Partial<ReturnCustody> = {},
  meta: { page?: number; page_size?: number; as_of_seq?: number; correlation_id?: string } = {}
) {
  return {
    status: 200,
    json: {
      data: {
        return_id: RET_ID,
        current_holder_user_id: USER_A,
        page_chain_intact: true,
        events: [makeEvent(2, 'ACCESS'), makeEvent(1, 'HANDOVER')],
        ...data,
      },
      meta: {
        correlation_id: meta.correlation_id ?? 'custody-ok',
        page: meta.page ?? 1,
        page_size: meta.page_size ?? 20,
        as_of_seq: meta.as_of_seq ?? 2,
      },
    },
  };
}

test('shows sealed custody chain, records handover with Idempotency-Key and passes a11y', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let handedOver = false;
  const handoverCalls: { body: unknown; key: string | undefined }[] = [];

  await serve(
    page,
    (url, route) => {
      if (route.request().method() === 'POST' && url.pathname.endsWith('/handovers')) {
        handedOver = true;
        handoverCalls.push({
          body: route.request().postDataJSON(),
          key: route.request().headers()['idempotency-key'],
        });
        return {
          status: 201,
          json: {
            data: makeEvent(3, 'HANDOVER'),
            meta: { correlation_id: 'handover-ok', replayed: false },
          },
        };
      }
      return custodyReply(
        handedOver
          ? {
              current_holder_user_id: USER_B,
              events: [makeEvent(4, 'ACCESS'), makeEvent(3, 'HANDOVER')],
            }
          : {},
        { as_of_seq: handedOver ? 4 : 2 }
      );
    },
    options
  );

  await expect(page.getByTestId('custody-seal-badge')).toContainText('Chuỗi niêm phong nguyên vẹn');
  const holder = page.getByTestId('custody-current-holder');
  const holderDetails = holder.getByText('Chi tiết kỹ thuật', { exact: true });
  await expect(holder.getByText(USER_A, { exact: true })).toBeHidden();
  await holderDetails.click();
  await expect(holder.getByText(USER_A, { exact: true })).toBeVisible();
  await holderDetails.click();

  const submit = page.getByRole('button', { name: 'Ghi nhận bàn giao' });
  await expect(submit).toBeDisabled();

  const recipient = page.getByLabel('Mã nhân sự nhận bàn giao', { exact: true });
  await recipient.fill(USER_B);
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(holder).toContainText(USER_B);
  await expect(holder.getByText(USER_B, { exact: true })).toBeHidden();
  await holderDetails.click();
  await expect(holder.getByText(USER_B, { exact: true })).toBeVisible();
  await expect(holder.getByText(USER_A, { exact: true })).toHaveCount(0);
  await holderDetails.click();
  expect(handoverCalls.length).toBe(1);
  expect(handoverCalls[0].body).toEqual({ to_user_id: USER_B });
  expect(handoverCalls[0].key?.length).toBeGreaterThanOrEqual(16);

  const history = page.getByRole('region', { name: 'Bảng lịch sử chuỗi lưu giữ' });
  await expect(submit).toBeDisabled();
  await recipient.focus();
  await page.keyboard.press('Tab');
  await expect(history).toBeFocused();
  await expect(history).toHaveAttribute('tabindex', '0');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(history.getByRole('row').nth(1)).toHaveClass(/(^| )grid( |$)/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('displays prominent tamper warning when page_chain_intact is false', async ({ page }) => {
  await serve(page, () => custodyReply({ page_chain_intact: false }), options);
  await expect(page.getByTestId('custody-seal-badge')).toContainText(
    'Phát hiện sai lệch niêm phong'
  );
  await expect(page.getByTestId('custody-tamper-alert')).toBeVisible();
});

test('handles 409 CUSTODY_SAME_HOLDER without leaking server text', async ({ page }) => {
  allow(page, 409);
  await serve(
    page,
    (url, route) => {
      if (route.request().method() === 'POST' && url.pathname.endsWith('/handovers')) {
        return failure(409, 'CUSTODY_SAME_HOLDER');
      }
      return custodyReply();
    },
    options
  );

  await page.getByLabel('Mã nhân sự nhận bàn giao', { exact: true }).fill(USER_A);
  await page.getByRole('button', { name: 'Ghi nhận bàn giao' }).click();

  const warn = page.getByTestId('handover-feedback-warn');
  await expect(warn).toContainText('đang là người giữ kiện hoàn hiện tại');
  await expect(warn).not.toContainText(SECRET);
});

test('404 shows not-found panel and 401 ends session cleanly', async ({ page }) => {
  allow(page, 404);
  await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), options);
  await expect(page.getByTestId('state-not-found')).toBeVisible();
  const missing = page.getByTestId('state-not-found');
  const reference = missing.getByText('corr-404', { exact: true });
  await expect(reference).toBeHidden();
  await missing.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
});

test('403 shows forbidden panel and hides custody history', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByTestId('custody-seal-badge')).toHaveCount(0);
});

test('401 ends session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  const signedOut = page.getByTestId('signed-out');
  const reference = signedOut.getByText('corr-401', { exact: true });
  await expect(reference).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
});
