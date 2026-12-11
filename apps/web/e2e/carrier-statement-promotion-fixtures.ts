import { test, type Route } from '@playwright/test';
import { ACCOUNT } from '../src/tests/carrier-statement-validation-fixture';

// FEAT-IMP-04 Slice B3 (AC-IMP-04-26…29, D39–D44): real CarrierStatementsPage + AuthProvider
// bundled with bun build against stubbed upload, history, validation, audit-period, and A3
// promotion endpoints. Every on-contract stub is checked against docs/product-spec/contracts/openapi.yaml.
export const ORIGIN = 'http://carrier-statement-promotion.test';
export const UPLOAD_PATH = '/api/v1/carrier-statements/imports';
export const PERIODS_PATH = '/api/v1/audit-periods';

export const IMPORT_1 = '22222222-2222-4222-8222-222222222222';
export const IMPORT_2 = '33333333-3333-4333-8333-333333333333';
export const OLD_IMPORT = '77777777-7777-4777-8777-777777777777';
export const PERIOD_OPEN_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
export const PERIOD_OPEN_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
export const PERIOD_CLOSED_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
export const BATCH_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
export const BATCH_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
export const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
export const RAW_FILE_ID = '55555555-5555-4555-8555-555555555555';
export const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;
export const SERVER_TEXT = 'SERVER-PROMOTION-SECRET-DIAGNOSTIC';

export const GET_IMPORT_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)$/;
export const VALIDATION_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation$/;
export const VALIDATION_ISSUES_RE =
  /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation\/issues$/;
export const PROMOTION_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/promotion$/;

export interface StubReply {
  status: number;
  json?: unknown;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  offContract?: boolean;
}

export type Answer = StubReply | 'drop' | ((route: Route) => Promise<void> | void);

export interface SeenPeriodRead {
  search: string;
  params: Record<string, string>;
  auth: string | undefined;
}

export interface SeenPromotion {
  importId: string;
  auth: string | undefined;
  body: Record<string, unknown>;
}

export interface Harness {
  optionsFailure?: StubReply;
  uploads: Answer[];
  listImports: Answer[];
  getImports: Answer[];
  validations: Answer[];
  issuePages: Answer[];
  periods: Answer[];
  promotions: Answer[];
  seenPeriods: SeenPeriodRead[];
  seenPromotions: SeenPromotion[];
  allowedStatuses: number[];
  allowedFailures: string[];
  problems: string[];
}

export function makeImportPayload(
  status: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: IMPORT_1,
    carrier_account_id: ACCOUNT,
    revision: 2,
    status,
    file_name: 'bang-ke.csv',
    file_size_bytes: 128,
    file_sha256: 'a'.repeat(64),
    mapping_version: 1,
    normalization_version: 1,
    line_count: status === 'BLOCKED' ? 9 : 5,
    error_line_count: status === 'BLOCKED' ? 1 : 0,
    warning_line_count: status === 'BLOCKED' ? 6 : 1,
    batches: [
      {
        batch_ref: 'LOT-01',
        line_count: 3,
        cod_total_vnd: 1_500_000,
        fee_total_vnd: 45_000,
        declared_cod_total_vnd: status === 'BLOCKED' ? 1_400_000 : 1_500_000,
        declared_fee_total_vnd: 45_000,
        control_status: status === 'BLOCKED' ? 'MISMATCH' : 'MATCHED',
      },
      {
        batch_ref: 'LOT-02',
        line_count: 2,
        cod_total_vnd: 600_000,
        fee_total_vnd: 30_000,
        declared_cod_total_vnd: 600_000,
        declared_fee_total_vnd: 30_000,
        control_status: 'MATCHED',
      },
    ],
    issues:
      status === 'BLOCKED'
        ? [{ row_number: 4, field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }]
        : [
            {
              row_number: 3,
              field: 'charged_weight_g',
              code: 'DATA_INCOMPLETE',
              severity: 'WARNING',
            },
          ],
    issues_truncated: false,
    created_by: ACTOR_ID,
    created_at: '2026-12-06T03:00:00.000Z',
    ...over,
  };
}

export function makeSummaryPayload(
  status: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  const full = makeImportPayload(status, over);
  const { issues: _i, issues_truncated: _t, ...summary } = full;
  return summary;
}

export function makePeriod(
  id: string,
  status: 'OPEN' | 'CLOSED',
  start: string,
  end: string,
  account = ACCOUNT
): Record<string, unknown> {
  return {
    id,
    carrier_account_id: account,
    period_start: start,
    period_end: end,
    status,
    closed_at: status === 'CLOSED' ? '2026-12-01T02:00:00.000Z' : null,
    closed_by: status === 'CLOSED' ? ACTOR_ID : null,
    created_by: ACTOR_ID,
    created_at: '2026-12-01T00:00:00.000Z',
  };
}

export function makePromotionData(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    import_id: IMPORT_1,
    revision: 2,
    period_id: PERIOD_OPEN_1,
    raw_source_file_id: RAW_FILE_ID,
    promoted_by: ACTOR_ID,
    promoted_at: '2026-12-06T04:15:00.000Z',
    batches: [
      {
        settlement_batch_id: BATCH_1,
        external_batch_ref: 'LOT-01',
        line_count: 3,
        carrier_reported_amount_vnd: 1_455_000,
        outcome: 'CREATED',
        superseded_import_id: null,
      },
      {
        settlement_batch_id: BATCH_2,
        external_batch_ref: 'LOT-02',
        line_count: 2,
        carrier_reported_amount_vnd: 570_000,
        outcome: 'SUPERSEDED',
        superseded_import_id: OLD_IMPORT,
      },
    ],
    ...over,
  };
}

export const periodsReply = (
  items: Record<string, unknown>[],
  correlationId = 'corr-periods-1',
  page = 1
): StubReply => ({
  status: 200,
  json: {
    data: items,
    meta: { correlation_id: correlationId, page, page_size: 200 },
  },
});

export const promotionReply = (
  status: 200 | 201,
  over: Record<string, unknown> = {},
  correlationId = `corr-promo-${status}`,
  offContract = false
): StubReply => ({
  status,
  offContract,
  json: {
    data: makePromotionData(over),
    meta: { correlation_id: correlationId },
  },
});

export const errorReply = (
  status: number,
  code: string,
  correlationId: string,
  extra: Record<string, unknown> = {}
): StubReply => ({
  status,
  json: {
    error: {
      code,
      message: SERVER_TEXT,
      retryable: status === 503 || code === 'CONFLICT',
      ...extra,
    },
    meta: { correlation_id: correlationId },
  },
});
