import type { QuoteSnapshotInput } from './quote-snapshot';

/** Shared FEAT-QTE-03 test fixtures: a chosen GHN option and the exchange it came from. */
export const RECEIVED = Date.parse('2026-12-03T03:00:00.000Z');
export const NOW = RECEIVED + 60_000;
export const REQUEST_BODY =
  '{"from_district_id":1442,"to_ward_code":"20308","weight":1200,"cod_value":250000}';
export const RESPONSE_BODY =
  '{"code":200,"data":{"total":70400,"service_fee":45000,"insurance_fee":5000,"cod_fee":10000}}';

export function option(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    service_code: 'GHN_STANDARD',
    fees: [
      { code: 'INSURANCE_FEE', amount_vnd: 5000 },
      { code: 'COD_FEE', amount_vnd: 10000 },
      { code: 'VAT', amount_vnd: 6400 },
      { code: 'BASE_FREIGHT', amount_vnd: 45000 },
      { code: 'REMOTE_AREA_SURCHARGE', amount_vnd: 4000 },
    ],
    total_fee_vnd: 70400,
    expires_at: '2026-12-03T10:30:00+07:00',
    ...overrides,
  };
}

export function snapshotInput(
  ids: { merchant: string; order: string; account: string; actor: string },
  overrides: Partial<QuoteSnapshotInput> = {},
  exchange: Record<string, unknown> = {}
): QuoteSnapshotInput {
  return {
    merchant_id: ids.merchant,
    actor_user_id: ids.actor,
    order_id: ids.order,
    carrier_account_id: ids.account,
    capture_key: 'select-qte03-0001',
    correlation_id: '6f1c2f5e-3b7a-4c1d-9e2f-0a1b2c3d4e5f',
    exchange: {
      request_body: REQUEST_BODY,
      response_body: RESPONSE_BODY,
      adapter_version: 'ghn-adapter@1.4.0',
      received_at_ms: RECEIVED,
      ...exchange,
    },
    option: option(),
    ...overrides,
  };
}
