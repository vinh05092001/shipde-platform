import type { components, SettlementBatch, SettlementPeriod } from '@shipde/contracts';

export const LINE_ID = '11111111-1111-4111-8111-111111111111';
export const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
export const IMPORT_ID = '33333333-3333-4333-8333-333333333333';
export const LINK_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
export const PERIOD_ID = '66666666-6666-4666-8666-666666666666';
const BATCH_ID = '77777777-7777-4777-8777-777777777777';
export const FULL_ID = '88888888-8888-4888-8888-888888888888';
export const BATCH = 'BATCH-2026-12';
export const ALT_BATCH = 'DOT-12';
const NOW = '2026-12-05T10:00:00.000Z';
const HASH = 'a'.repeat(64);

export const envelope = (data: unknown, correlation_id = 'corr-list-1') => ({
  json: { data, meta: { correlation_id } },
});

const summary: components['schemas']['BankStatementImportSummary'] = {
  id: IMPORT_ID,
  revision: 1,
  status: 'STAGED',
  file_name: 'Sao kê tháng 12.csv',
  file_size_bytes: 200,
  file_sha256: HASH,
  mapping_version: 1,
  normalization_version: 1,
  line_count: 4,
  error_line_count: 0,
  warning_line_count: 0,
  duplicate_line_count: 0,
  candidate_line_count: 3,
  created_by: ACTOR_ID,
  created_at: NOW,
};

const line = (
  n: number,
  direction: 'CREDIT' | 'DEBIT' = 'CREDIT'
): components['schemas']['BankStatementLine'] => ({
  row_number: n,
  status: 'VALID',
  transaction_id: `TX-00${n}`,
  posted_at: NOW,
  amount_vnd: 1000000,
  direction,
  transfer_reference: BATCH,
  counterparty_name_masked: null,
  is_duplicate: false,
  raw_sha256: HASH,
  canonical_sha256: HASH,
  raw_payload: {},
  issues: [],
});

const anchor = { bank_line_id: LINE_ID, carrier_account_id: ACCOUNT_ID, batch_ref: BATCH };
const link = {
  ...anchor,
  id: LINK_ID,
  carrier_statement_import_id: IMPORT_ID,
  amount_vnd: 600000,
  allocated_by: ACTOR_ID,
  created_at: NOW,
};
const reference: components['schemas']['BankReferenceMatchLink'] = {
  ...anchor,
  id: LINK_ID,
  carrier_statement_import_id: IMPORT_ID,
  import_id: IMPORT_ID,
  row_number: 1,
  transaction_id: 'TX-001',
  match_kind: 'EXACT_REFERENCE',
  matched_by: ACTOR_ID,
  created_at: NOW,
};

const period: SettlementPeriod = {
  id: PERIOD_ID,
  carrier_account_id: ACCOUNT_ID,
  period_start: '2026-12-01',
  period_end: '2026-12-31',
  status: 'OPEN',
  closed_at: null,
  closed_by: null,
  created_at: NOW,
  created_by: ACTOR_ID,
};
const batch: SettlementBatch = {
  id: BATCH_ID,
  period_id: PERIOD_ID,
  carrier_account_id: ACCOUNT_ID,
  external_batch_ref: ALT_BATCH,
  carrier_reported_amount_vnd: 900000,
  carrier_reported_waybill_count: null,
  carrier_transfer_status: 'NOT_REPORTED',
  carrier_reported_on: null,
  bank_status: 'NO_DATA',
  bank_received_amount_vnd: null,
  bank_observed_amount_vnd: null,
  bank_observation_version: 0,
  created_at: NOW,
  updated_at: NOW,
};

export function pickerReply(path: string) {
  if (path === '/api/v1/bank-statements/imports')
    return envelope({ items: [summary], next_cursor: null });
  if (path.endsWith('/lines'))
    return envelope({
      import_id: IMPORT_ID,
      items: [line(1), line(2), line(3), line(4, 'DEBIT')],
      next_cursor: null,
    });
  if (path.endsWith('/bank-reference-matches'))
    return envelope({
      items: [
        reference,
        {
          ...reference,
          id: FULL_ID,
          row_number: 2,
          transaction_id: 'TX-002',
          bank_line_id: FULL_ID,
        },
      ],
      has_more: false,
    });
  if (path.endsWith('/api/v1/audit-periods'))
    return {
      json: { data: [period], meta: { correlation_id: 'corr-period', page: 1, page_size: 200 } },
    };
  return {
    json: {
      data: [batch],
      meta: { correlation_id: 'corr-batches', page: 1, page_size: 50 },
      totals: {
        batch_count: 1,
        carrier_reported_amount_vnd: 900000,
        carrier_reported_waybill_count: 0,
        batches_without_waybill_count: 1,
        bank_received_amount_vnd: 0,
        batches_without_bank_data: 1,
      },
    },
  };
}

export function byLine(allocated: number, id = LINE_ID) {
  return envelope({
    items: allocated === 600000 ? [link] : [],
    has_more: false,
    line: {
      bank_line_id: id,
      transaction_id: id === FULL_ID ? 'TX-002' : 'TX-001',
      amount_vnd: 1000000,
      allocated_vnd: allocated,
      remaining_vnd: 1000000 - allocated,
    },
    batch: null,
  });
}

export function byBatch(remaining = 600000, ref = BATCH) {
  return envelope({
    items: remaining < 0 ? [{ ...link, batch_ref: ref }] : [],
    line: null,
    has_more: false,
    batch: {
      carrier_account_id: ACCOUNT_ID,
      batch_ref: ref,
      carrier_statement_import_id: IMPORT_ID,
      net_vnd: remaining < 0 ? 50000 : remaining,
      allocated_vnd: remaining < 0 ? 60000 : 0,
      remaining_vnd: remaining,
      over_allocated: remaining < 0,
    },
  });
}

export const created = {
  ...envelope({
    ...link,
    transaction_id: 'TX-001',
    line_amount_vnd: 1000000,
    line_allocated_vnd: 600000,
    line_remaining_vnd: 400000,
    batch_net_vnd: 600000,
    batch_allocated_vnd: 600000,
    batch_remaining_vnd: 0,
  }),
  status: 201,
};

export const reversed = envelope({
  ...anchor,
  allocation_id: LINK_ID,
  carrier_statement_import_id: IMPORT_ID,
  amount_vnd: 600000,
  allocated_by: ACTOR_ID,
  allocated_at: NOW,
  reversed_by: ACTOR_ID,
  reversed_at: NOW,
  reason_code: 'WRONG_AMOUNT',
  note: 'Điều chỉnh số tiền',
});
