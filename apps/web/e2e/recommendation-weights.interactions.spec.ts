import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { RecommendationWeights } from '@shipde/contracts';
import { RECOMMENDATION_WEIGHTS_PATH } from '../src/features/recommendation-weights/recommendation-weights-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const WEIGHTS_ID_1 = '11111111-2222-4333-8444-555555555555';
const WEIGHTS_ID_2 = '22222222-3333-4444-8555-666666666666';
const ACTOR_ID = '66666666-7777-4888-8999-000000000000';

// The shell role holds the edit permission (iam:shop_config); the read-only test below drops it.
const options = {
  list: RECOMMENDATION_WEIGHTS_PATH,
  at: '/settings/recommendation-weights',
  permissions: ['shipment:quote_carrier', 'iam:shop_config'],
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import RecommendationWeightsPage from './src/app/settings/recommendation-weights/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><RecommendationWeightsPage /></AppShell></AuthProvider>);
  };
`);

function defaultWeights(): RecommendationWeights {
  return {
    id: null,
    version: 0,
    source: 'DEFAULT',
    cost_weight: 50,
    speed_weight: 30,
    reliability_weight: 20,
    created_by: null,
    created_at: null,
  };
}

function savedWeights(over: Partial<RecommendationWeights> = {}): RecommendationWeights {
  return {
    id: WEIGHTS_ID_1,
    version: 1,
    source: 'SHOP',
    cost_weight: 70,
    speed_weight: 20,
    reliability_weight: 10,
    created_by: ACTOR_ID,
    created_at: '2026-12-05T10:30:00.000Z',
    ...over,
  };
}

const okGet = (data: RecommendationWeights, correlationId = 'weights-get') => ({
  status: 200,
  json: { data, meta: { correlation_id: correlationId } },
});

const okSave = (data: RecommendationWeights, correlationId = 'weights-save') => ({
  status: 201,
  json: { data, meta: { correlation_id: correlationId } },
});

test('loads default 50/30/20 weights, validates live sum, saves v1 and passes a11y', async ({
  page,
}) => {
  const posts: unknown[] = [];
  let releaseSave: (() => void) | null = null;

  await serve(
    page,
    async (_url, route) => {
      if (route.request().method() === 'GET') return okGet(defaultWeights());
      posts.push(route.request().postDataJSON());
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return okSave(savedWeights());
    },
    options
  );

  await expect(page.getByTestId('weights-version')).toHaveText('Phiên bản 0');
  await expect(page.getByTestId('weights-source-badge')).toHaveText('Mặc định hệ thống');
  const saveButton = page.getByRole('button', { name: 'Lưu trọng số' });
  await expect(saveButton).toBeDisabled();

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  // Changing one weight breaks the 100% sum and keeps submit disabled.
  await page.getByLabel('Cước phí (%)').fill('70');
  await expect(page.getByTestId('weights-sum-banner')).toContainText('120% (đang vượt 20%)');
  await expect(saveButton).toBeDisabled();

  // Completing a valid 100% sum enables submit.
  await page.getByLabel('Tốc độ giao (%)').fill('20');
  await page.getByLabel('Độ tin cậy (%)').fill('10');
  await expect(page.getByTestId('weights-sum-banner')).toContainText('Tổng trọng số: 100%');
  await expect(saveButton).toBeEnabled();

  await saveButton.click();
  await expect(page.getByRole('button', { name: 'Đang lưu…' })).toBeDisabled();
  expect(posts).toEqual([
    { expected_version: 0, cost_weight: 70, speed_weight: 20, reliability_weight: 10 },
  ]);

  releaseSave!();
  await expect(page.getByTestId('weights-feedback-success')).toContainText('phiên bản 1');
  await expect(page.getByTestId('weights-version')).toHaveText('Phiên bản 1');
  await expect(page.getByTestId('weights-source-badge')).toHaveText('Cấu hình cửa hàng');
  await expect(saveButton).toBeDisabled();
});

test('handles 409 conflict on save and reloads latest version 2', async ({ page }) => {
  allow(page, 409);
  let gets = 0;

  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') {
        gets += 1;
        return okGet(
          gets === 1
            ? savedWeights({
                version: 1,
                cost_weight: 50,
                speed_weight: 30,
                reliability_weight: 20,
              })
            : savedWeights({
                id: WEIGHTS_ID_2,
                version: 2,
                cost_weight: 20,
                speed_weight: 65,
                reliability_weight: 15,
              })
        );
      }
      return failure(409, 'CONFLICT');
    },
    options
  );

  await expect(page.getByTestId('weights-version')).toHaveText('Phiên bản 1');
  await page.getByRole('button', { name: 'Tiết kiệm cước (70 / 20 / 10)' }).click();
  await page.getByRole('button', { name: 'Lưu trọng số' }).click();

  const alert = page.getByTestId('weights-feedback-conflict');
  await expect(alert).toBeVisible();
  await expect(alert).not.toContainText(SECRET);
  await expect(alert).toContainText('corr-409');

  await page.getByRole('button', { name: 'Tải lại trọng số mới nhất' }).click();
  await expect(page.getByTestId('weights-version')).toHaveText('Phiên bản 2');
  await expect(page.getByLabel('Tốc độ giao (%)')).toHaveValue('65');
});

test('403 on save shows inline permission notice without leaking detail', async ({ page }) => {
  allow(page, 403);

  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') return okGet(defaultWeights());
      return failure(403, 'FORBIDDEN');
    },
    options
  );

  await page.getByRole('button', { name: 'Tiết kiệm cước (70 / 20 / 10)' }).click();
  await page.getByRole('button', { name: 'Lưu trọng số' }).click();

  const notice = page.getByTestId('weights-feedback-forbidden');
  await expect(notice).toBeVisible();
  await expect(notice).not.toContainText(SECRET);
  await expect(page.getByTestId('weights-version')).toHaveText('Phiên bản 0');
});

test('403 on load renders forbidden panel and hides controls', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu trọng số' })).toHaveCount(0);
});

test('401 on load and save ends session with sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') return okGet(defaultWeights());
      return failure(401, 'UNAUTHORIZED');
    },
    options
  );

  await page.getByRole('button', { name: 'Tiết kiệm cước (70 / 20 / 10)' }).click();
  await page.getByRole('button', { name: 'Lưu trọng số' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('drops malformed weights summing != 100 and recovers on retry', async ({ page }) => {
  let first = true;
  await serve(
    page,
    () => {
      if (first) {
        first = false;
        return okGet({ ...defaultWeights(), cost_weight: 60 });
      }
      return okGet(defaultWeights());
    },
    options
  );

  await expect(page.getByTestId('state-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('weights-version')).toHaveText('Phiên bản 0');
});

test('a role without iam:shop_config reads the weights with no edit controls and no POST', async ({
  page,
}) => {
  const methods: string[] = [];
  await serve(
    page,
    (_url, route) => {
      methods.push(route.request().method());
      return okGet(savedWeights());
    },
    { ...options, permissions: ['shipment:quote_carrier'] }
  );

  await expect(page.getByTestId('weights-version')).toHaveText('Phiên bản 1');
  await expect(page.getByTestId('weights-read-only')).toContainText('Chỉ xem');
  await expect(page.getByLabel('Cước phí (%)')).toBeDisabled();
  await expect(page.getByLabel('Tốc độ giao (%)')).toBeDisabled();
  await expect(page.getByLabel('Độ tin cậy (%)')).toBeDisabled();
  await expect(page.getByRole('button', { name: /Mặc định \(50/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lưu trọng số' })).toHaveCount(0);
  expect(methods.every((method) => method === 'GET')).toBe(true);
});
