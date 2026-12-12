import AxeBuilder from '@axe-core/playwright';
import { addLocationStyles } from './location-list-layout';
import { expect, test, type Page } from '@playwright/test';
import { priceKey } from '../src/features/shipment-create/comparison-choice';
import { contractErrors } from './openapi-response';
import { ACCOUNT, command } from './shipment-create-fixtures';
import { draft, ID, USER, type Stub } from './shipment-draft-fixtures';

export function draftQuoteScenarios(
  open: (page: Page, queues: { get?: Stub[]; create?: Stub[] }, query: string) => Promise<void>,
  sent: WeakMap<Page, { key: string; body: unknown }[]>
) {
  for (const scenario of ['same', 'changed', 'unsupported'] as const)
    test('order-bound quote confirmation: ' + scenario, async ({ page }) => {
      const at = new Date().toISOString();
      const snapshotId = '44444444-1111-4333-8444-555555555555';
      const key = priceKey(ACCOUNT, 'GHN_23', at);
      await page.addInitScript(({ key }) => sessionStorage.setItem(key, '25000'), { key });
      const price = scenario === 'changed' ? 26000 : 25000;
      let calls = 0;
      const captureKeys: string[] = [];
      const path = '/api/v1/orders/' + USER + '/quote-snapshots';
      await page.route('**' + path, (route) => {
        calls++;
        expect(route.request().postDataJSON()).toEqual({
          draft_id: ID,
          version: 3,
          carrier_account_id: ACCOUNT,
          service_code: 'GHN_23',
          total_fee_vnd: calls === 1 ? 25000 : price,
        });
        const captureKey = route.request().headers()['idempotency-key'];
        expect(captureKey).toBeTruthy();
        captureKeys.push(captureKey);
        const meta = { correlation_id: 'capture-test' };
        if (scenario === 'unsupported')
          return route.fulfill({
            status: 422,
            json: {
              error: {
                code: 'QUOTE_UNAVAILABLE',
                message: 'Tuyến này không phục vụ',
                retryable: false,
              },
              meta,
            },
          });
        if (scenario === 'changed' && calls === 1) {
          const json = {
            error: {
              code: 'QUOTE_CHANGED',
              message: 'Giá hãng vừa thay đổi',
              retryable: true,
              quote: {
                total_fee_vnd: price,
                service_code: 'GHN_23',
                fees: [{ code: 'BASE_FREIGHT', amount_vnd: price }],
                source: 'GHN',
                fetched_at: at,
              },
            },
            meta,
          };
          expect(contractErrors('captureQuoteSnapshot', 409, json)).toEqual([]);
          return route.fulfill({ status: 409, json });
        }
        const body = { body: null, sha256: 'a'.repeat(64) };
        const json = {
          data: {
            id: snapshotId,
            order_id: USER,
            carrier_account_id: ACCOUNT,
            carrier_code: 'GHN',
            service_code: 'GHN_23',
            request: body,
            response: body,
            normalized: { sla: { estimated_delivery_at: at } },
            total_payable_vnd: price,
            fee_catalog_revision: 'rev',
            adapter_version: 'fixture',
            received_at: at,
            leadtime_received_at: at,
            expires_at: new Date(Date.now() + 600000).toISOString(),
            expiry_source: 'PROVIDER',
            captured_by: USER,
            captured_at: at,
            integrity: 'VERIFIED',
          },
          meta,
        };
        expect(contractErrors('captureQuoteSnapshot', 201, json)).toEqual([]);
        return route.fulfill({ status: 201, json });
      });
      await open(
        page,
        { get: [draft(3), draft(3, { status: 'CREATED' })], create: [command('CREATED', 3)] },
        '?' +
          new URLSearchParams({
            carrier_account_id: ACCOUNT,
            service_code: 'GHN_23',
            handoff: 'dropoff',
            compared_at: at,
          })
      );
      await expect(page.getByLabel('Tài khoản hãng vận chuyển')).toHaveValue(ACCOUNT);
      await expect(page.getByText(/Tự mang ra bưu cục/)).toBeVisible();
      const send = page.getByTestId('create-send');
      await expect(send).toBeDisabled();
      expect(calls).toBe(0);
      await page.getByRole('button', { name: 'Xác nhận báo giá' }).click();
      if (scenario === 'unsupported') {
        await expect(
          page.getByRole('alert').filter({ hasText: 'Tuyến này không phục vụ' })
        ).toBeVisible();
        await expect(send).toBeDisabled();
        expect(sent.get(page)).toEqual([]);
        return;
      }
      if (scenario === 'changed') {
        await expect(
          page.getByRole('status').filter({ hasText: /Giá hãng vừa thay đổi · 25\.000.*→ 26\.000/ })
        ).toBeVisible();
        await expect(page.getByText(/Giá mới · GHN · \d{2}:\d{2}/)).toBeVisible();
        await expect(send).toBeDisabled();
        expect(sent.get(page)).toEqual([]);
        expect(calls).toBe(1);
        await addLocationStyles(page);
        const panel = page.getByTestId('create-section');
        const accept = panel.getByRole('button', { name: 'Xác nhận giá mới' });
        const chooseAgain = panel.getByRole('link', { name: 'Chọn lại' });
        await expect(chooseAgain).toHaveAttribute(
          'href',
          '/shipping-options/compare?draft_id=' + ID
        );
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          expect((await accept.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          expect((await chooseAgain.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          expect(
            (
              await new AxeBuilder({ page })
                .include('[data-testid="create-section"]')
                .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
                .analyze()
            ).violations
          ).toEqual([]);
          await panel.screenshot({
            path: test.info().outputPath('captured-quote-' + width + '.png'),
          });
        }
        await accept.focus();
        await page.keyboard.press('Enter');
      }
      await expect(send).toBeEnabled();
      await expect(page.getByText(/Nguồn giá · GHN/)).toBeVisible();
      await send.click();
      await expect(page.getByTestId('create-created')).toBeVisible();
      expect(calls).toBe(scenario === 'changed' ? 2 : 1);
      expect(new Set(captureKeys).size).toBe(calls);
      expect(sent.get(page)?.map((c) => c.body)).toEqual([
        { version: 3, carrier_account_id: ACCOUNT, quote_snapshot_id: snapshotId },
      ]);
    });
}
