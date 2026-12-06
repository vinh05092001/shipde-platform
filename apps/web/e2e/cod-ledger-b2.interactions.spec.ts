import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { entry, registerLedgerHarness, serve, short } from './cod-ledger-harness';

registerLedgerHarness();

const IMP_1 = '33333333-3333-4333-8333-333333333333';

test('filters COD ledger by delivery period, renders bank-received column, batch drill-down, summary card, and passes axe', async ({
  page,
}) => {
  const e1 = entry(1);
  const e2 = short(2);

  const seen = await serve(page, (url) => {
    const hasPeriod = url.searchParams.has('from') && url.searchParams.has('to');
    return {
      status: 200,
      json: {
        data: [e1, e2],
        bank_legs: [
          {
            shipment_id: e1.shipment_id,
            bank_status: 'RECEIVED',
            bank_received_cod_vnd: 250000,
            bank_batch: {
              batch_ref: 'GHN-B01',
              carrier_statement_import_id: IMP_1,
              net_vnd: 230000,
              allocated_vnd: 230000,
            },
          },
          {
            shipment_id: e2.shipment_id,
            bank_status: 'AWAITING_BANK',
            bank_received_cod_vnd: null,
            bank_batch: {
              batch_ref: 'GHN-B02',
              carrier_statement_import_id: IMP_1,
              net_vnd: 180000,
              allocated_vnd: 0,
            },
          },
        ],
        summary: hasPeriod
          ? {
              from: url.searchParams.get('from'),
              to: url.searchParams.get('to'),
              states: [
                {
                  state: 'AWAITING_CARRIER_REPORT',
                  totals: {
                    shipment_count: 0,
                    expected_cod_vnd: 0,
                    carrier_reported_cod_vnd: null,
                    bank_received_count: 0,
                    bank_received_cod_vnd: 0,
                  },
                },
                {
                  state: 'MATCHED',
                  totals: {
                    shipment_count: 1,
                    expected_cod_vnd: 250000,
                    carrier_reported_cod_vnd: 250000,
                    bank_received_count: 1,
                    bank_received_cod_vnd: 250000,
                  },
                },
                {
                  state: 'SHORT',
                  totals: {
                    shipment_count: 1,
                    expected_cod_vnd: 250000,
                    carrier_reported_cod_vnd: 200000,
                    bank_received_count: 0,
                    bank_received_cod_vnd: 0,
                  },
                },
                {
                  state: 'OVER',
                  totals: {
                    shipment_count: 0,
                    expected_cod_vnd: 0,
                    carrier_reported_cod_vnd: 0,
                    bank_received_count: 0,
                    bank_received_cod_vnd: 0,
                  },
                },
                {
                  state: 'MULTIPLE_STATEMENTS',
                  totals: {
                    shipment_count: 0,
                    expected_cod_vnd: 0,
                    carrier_reported_cod_vnd: null,
                    bank_received_count: 0,
                    bank_received_cod_vnd: 0,
                  },
                },
              ],
              total: {
                shipment_count: 2,
                expected_cod_vnd: 500000,
                carrier_reported_cod_vnd: 450000,
                bank_received_count: 1,
                bank_received_cod_vnd: 250000,
              },
            }
          : null,
        meta: { correlation_id: 'corr-cod-b2', page: 1, page_size: 50 },
      },
    };
  });

  await expect(page.getByTestId(`ledger-bank-${e1.shipment_id}`)).toContainText('Đã về ngân hàng');
  await expect(page.getByTestId(`ledger-bank-${e2.shipment_id}`)).toContainText('Chờ tiền về NH');

  await page.getByLabel('Giao từ ngày (YYYY-MM-DD)').fill('2026-01-01');
  await page.getByLabel('Giao đến ngày (YYYY-MM-DD)').fill('2026-06-01');
  await page.getByTestId('cod-period-apply').click();
  await expect(page.getByTestId('cod-period-error')).toContainText('92 ngày');
  expect(seen.length).toBe(1);

  await page.getByLabel('Giao từ ngày (YYYY-MM-DD)').fill('2026-12-01');
  await page.getByLabel('Giao đến ngày (YYYY-MM-DD)').fill('2026-12-06');
  await page.getByTestId('cod-period-apply').click();

  await expect(page.getByTestId('cod-ledger-summary')).toBeVisible();
  await expect(page.getByTestId('cod-ledger-summary')).toContainText('500.000 đ');
  await expect(page.getByTestId('cod-ledger-summary')).toContainText('250.000 đ');
  expect(seen.at(-1)?.searchParams.get('from')).toBe('2026-12-01');
  expect(seen.at(-1)?.searchParams.get('to')).toBe('2026-12-06');

  await page
    .getByTestId(`ledger-row-${e1.shipment_id}`)
    .getByRole('button', { name: /Xem chi tiết/ })
    .click();
  await expect(page.getByTestId(`ledger-detail-${e1.shipment_id}`)).toContainText('GHN-B01');

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
