// FEAT-BAT-01 Slice B: contract-shaped answers shared by the settlement-batches web tests.
export const PERIOD_ID = '11111111-1111-4111-8111-111111111111';
export const BATCH_ID = '22222222-2222-4222-8222-222222222222';
export const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const AT = '2026-12-04T08:00:00.000Z';

type Over = Record<string, unknown>;

export const period = (over: Over = {}): Over => ({
  id: PERIOD_ID,
  carrier_account_id: ACCOUNT_ID,
  period_start: '2026-11-01',
  period_end: '2026-11-30',
  status: 'OPEN',
  closed_at: null,
  closed_by: null,
  created_by: USER_ID,
  created_at: AT,
  ...over,
});

export const batch = (over: Over = {}): Over => ({
  id: BATCH_ID,
  period_id: PERIOD_ID,
  carrier_account_id: ACCOUNT_ID,
  external_batch_ref: 'GHN-LOT-7',
  carrier_reported_amount_vnd: 1_500_000,
  carrier_reported_waybill_count: 3,
  carrier_transfer_status: 'REPORTED',
  carrier_reported_on: '2026-11-20',
  bank_status: 'RECEIVED_SHORT',
  bank_received_amount_vnd: 1_200_000,
  bank_observed_amount_vnd: 100_000,
  bank_observation_version: 1,
  created_at: AT,
  updated_at: AT,
  ...over,
});

export const periodTotals = (over: Over = {}): Over => ({
  batch_count: 2,
  carrier_reported_amount_vnd: 2_000_000,
  carrier_reported_waybill_count: 3,
  batches_without_waybill_count: 1,
  bank_received_amount_vnd: 1_200_000,
  batches_without_bank_data: 1,
  ...over,
});

export const line = (over: Over = {}): Over => ({
  id: '55555555-5555-4555-8555-555555555555',
  row_number: 2,
  waybill: 'GHN123',
  cod_vnd: 500_000,
  fee_total_vnd: 30_000,
  net_vnd: 470_000,
  ...over,
});

/** A MISMATCH batch: nets 1,410,000 against the 1,500,000 control amount, 3 lines as stated. */
export const lineTotals = (over: Over = {}): Over => ({
  line_count: 3,
  cod_vnd: 1_500_000,
  fee_total_vnd: 90_000,
  net_vnd: 1_410_000,
  carrier_reported_amount_vnd: 1_500_000,
  difference_vnd: -90_000,
  control_status: 'MISMATCH',
  carrier_reported_waybill_count: 3,
  waybill_count_status: 'MATCHED',
  ...over,
});

export const listBody = (data: unknown[], page: number, size: number, totals?: unknown) => ({
  data,
  meta: { correlation_id: 'corr-1', page, page_size: size },
  ...(totals === undefined ? {} : { totals }),
});
