import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { RoutingPolicy } from '@shipde/contracts';
import { ROUTING_POLICY_PATH } from '../src/features/routing-policy/routing-policy-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const POLICY_ID_1 = '11111111-2222-4333-8444-555555555555';
const POLICY_ID_2 = '22222222-3333-4444-8555-666666666666';
const ACTOR_ID = '66666666-7777-4888-8999-000000000000';

// The shell role holds the edit permission (iam:shop_config); the read-only test below drops it.
const options = {
  list: ROUTING_POLICY_PATH,
  at: '/settings/routing-policy',
  permissions: ['shipment:quote_carrier', 'iam:shop_config'],
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import RoutingPolicyPage from './src/app/settings/routing-policy/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><RoutingPolicyPage /></AppShell></AuthProvider>);
  };
`);

function defaultPolicy(): RoutingPolicy {
  return {
    id: null,
    version: 0,
    source: 'DEFAULT',
    enabled: false,
    strategy: 'BALANCED',
    created_by: null,
    created_at: null,
  };
}

function savedPolicy(over: Partial<RoutingPolicy> = {}): RoutingPolicy {
  return {
    id: POLICY_ID_1,
    version: 1,
    source: 'SHOP',
    enabled: true,
    strategy: 'FASTEST',
    created_by: ACTOR_ID,
    created_at: '2026-12-05T10:30:00.000Z',
    ...over,
  };
}

const okGet = (data: RoutingPolicy, correlationId = 'routing-get') => ({
  status: 200,
  json: { data, meta: { correlation_id: correlationId } },
});

const okSave = (data: RoutingPolicy, correlationId = 'routing-save') => ({
  status: 201,
  json: { data, meta: { correlation_id: correlationId } },
});

test('loads default policy, saves enabled FASTEST version 1 and passes a11y', async ({ page }) => {
  const posts: unknown[] = [];
  let releaseSave: (() => void) | null = null;

  await serve(
    page,
    async (_url, route) => {
      if (route.request().method() === 'GET') return okGet(defaultPolicy());
      posts.push(route.request().postDataJSON());
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return okSave(savedPolicy());
    },
    options
  );

  await expect(page.getByTestId('policy-version')).toHaveText('Phiên bản 0');
  await expect(page.getByTestId('policy-active-badge')).toHaveText('Đang tắt tự động chọn hãng');
  const saveButton = page.getByRole('button', { name: 'Lưu chính sách' });
  await expect(saveButton).toBeDisabled();

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Bật tự động chọn hãng cho cửa hàng').check();
  await page.getByLabel(/Giao nhanh nhất/).check();
  await expect(saveButton).toBeEnabled();

  await saveButton.click();
  await expect(page.getByRole('button', { name: 'Đang lưu…' })).toBeDisabled();
  expect(posts).toEqual([{ expected_version: 0, enabled: true, strategy: 'FASTEST' }]);

  releaseSave!();
  await expect(page.getByTestId('policy-feedback-success')).toContainText('phiên bản 1');
  await expect(page.getByTestId('policy-version')).toHaveText('Phiên bản 1');
  await expect(page.getByTestId('policy-active-badge')).toHaveText('Đang bật tự động chọn hãng');
  await expect(saveButton).toBeDisabled();
});

test('handles 409 conflict on save without losing context and reloads latest policy', async ({
  page,
}) => {
  allow(page, 409);
  let gets = 0;

  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') {
        gets += 1;
        return okGet(
          gets === 1
            ? savedPolicy({ version: 1, enabled: true, strategy: 'BALANCED' })
            : savedPolicy({ id: POLICY_ID_2, version: 2, enabled: true, strategy: 'CHEAPEST' })
        );
      }
      return failure(409, 'CONFLICT');
    },
    options
  );

  await expect(page.getByTestId('policy-version')).toHaveText('Phiên bản 1');
  await page.getByLabel(/Giao nhanh nhất/).check();
  await page.getByRole('button', { name: 'Lưu chính sách' }).click();

  const alert = page.getByTestId('policy-feedback-conflict');
  await expect(alert).toBeVisible();
  await expect(alert).not.toContainText(SECRET);
  await expect(alert).toContainText('corr-409');

  await page.getByRole('button', { name: 'Tải lại chính sách mới nhất' }).click();
  await expect(page.getByTestId('policy-version')).toHaveText('Phiên bản 2');
  await expect(page.getByLabel(/Cước phí thấp nhất/)).toBeChecked();
});

test('403 on save shows inline permission notice without hiding policy or leaking detail', async ({
  page,
}) => {
  allow(page, 403);

  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') return okGet(defaultPolicy());
      return failure(403, 'FORBIDDEN');
    },
    options
  );

  await page.getByLabel('Bật tự động chọn hãng cho cửa hàng').check();
  await page.getByRole('button', { name: 'Lưu chính sách' }).click();

  const notice = page.getByTestId('policy-feedback-forbidden');
  await expect(notice).toBeVisible();
  await expect(notice).not.toContainText(SECRET);
  await expect(page.getByTestId('policy-version')).toHaveText('Phiên bản 0');
});

test('403 on load renders forbidden panel and hides controls', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu chính sách' })).toHaveCount(0);
});

test('401 on load ends session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('401 on save ends session and hides policy controls', async ({ page }) => {
  allow(page, 401);
  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') return okGet(defaultPolicy());
      return failure(401, 'UNAUTHORIZED');
    },
    options
  );

  await page.getByLabel('Bật tự động chọn hãng cho cửa hàng').check();
  await page.getByRole('button', { name: 'Lưu chính sách' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('drops malformed policy payload and recovers cleanly on retry', async ({ page }) => {
  let first = true;
  await serve(
    page,
    () => {
      if (first) {
        first = false;
        return okGet({ ...defaultPolicy(), version: 99 });
      }
      return okGet(defaultPolicy());
    },
    options
  );

  await expect(page.getByTestId('state-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('policy-version')).toHaveText('Phiên bản 0');
});

test('a role without iam:shop_config reads the policy with no edit controls and no POST', async ({
  page,
}) => {
  const methods: string[] = [];
  await serve(
    page,
    (_url, route) => {
      methods.push(route.request().method());
      return okGet(savedPolicy());
    },
    { ...options, permissions: ['shipment:quote_carrier'] }
  );

  await expect(page.getByTestId('policy-version')).toHaveText('Phiên bản 1');
  await expect(page.getByTestId('policy-read-only')).toContainText('Chỉ xem');
  await expect(page.getByLabel('Bật tự động chọn hãng cho cửa hàng')).toBeDisabled();
  await expect(page.getByRole('radio').first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Lưu chính sách' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Đặt lại' })).toHaveCount(0);
  expect(methods.every((method) => method === 'GET')).toBe(true);
});
