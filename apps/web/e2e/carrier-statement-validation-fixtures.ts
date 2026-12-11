import { test, type Route } from '@playwright/test';
import { ACCOUNT, IMPORT, ok } from '../src/tests/carrier-statement-validation-fixture';

// FEAT-IMP-02 Slice B1 + B2 (AC-IMP-02-09…16, D13–D21): real CarrierStatementsPage + AuthProvider
// bundled with bun build against stubbed carrier statement upload, validation report, and paged
// issue-line endpoints. Every on-contract stub is checked against docs/product-spec/contracts/openapi.yaml.
// Fails on page errors, console errors, foreign/unexpected requests, undeclared HTTP 4xx/5xx,
// failed requests not allowed by the test, and any echoed server diagnostic text.
export const ORIGIN = 'http://carrier-statement-validation.test';
export const UPLOAD_PATH = '/api/v1/carrier-statements/imports';
export const UPLOAD_OPERATION = 'importCarrierStatement';
export const VALIDATION_OPERATION = 'getCarrierStatementValidation';
export const VALIDATION_ISSUES_OPERATION = 'listCarrierStatementValidationIssues';
export const IMPORT_2 = '33333333-3333-4333-8333-333333333333';
export const CREATED_BY = '44444444-4444-4444-8444-444444444444';
export const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;
export const SERVER_TEXT = 'SERVER-DIAGNOSTIC-SECRET-TEXT';
export const VALIDATION_PATH_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation$/;
export const VALIDATION_ISSUES_PATH_RE =
  /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation\/issues$/;

export interface StubReply {
  status: number;
  json?: unknown;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  /** Off-contract on purpose: skips OpenAPI response validation. */
  offContract?: boolean;
}

export type Answer = StubReply | 'drop' | ((route: Route) => Promise<void> | void);

export interface SeenUpload {
  auth: string | undefined;
  body: Record<string, unknown>;
}

export interface SeenValidation {
  importId: string;
  search: string;
  auth: string | undefined;
  postData: string | null;
}

export interface SeenIssuePage {
  importId: string;
  search: string;
  params: Record<string, string>;
  auth: string | undefined;
  postData: string | null;
}

export interface Harness {
  uploads: Answer[];
  validations: Answer[];
  issuePages: Answer[];
  seenUploads: SeenUpload[];
  seenValidations: SeenValidation[];
  seenIssuePages: SeenIssuePage[];
  allowedStatuses: number[];
  allowedFailures: string[];
  problems: string[];
}

export function makeUploadPayload(
  status: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: IMPORT,
    carrier_account_id: ACCOUNT,
    revision: 2,
    status,
    file_name: 'bang-ke.csv',
    file_size_bytes: 128,
    file_sha256: 'a'.repeat(64),
    mapping_version: 1,
    normalization_version: 1,
    line_count: status === 'BLOCKED' ? 9 : 3,
    error_line_count: status === 'BLOCKED' ? 1 : 0,
    warning_line_count: status === 'BLOCKED' ? 6 : 1,
    batches: [
      {
        batch_ref: 'B01',
        line_count: status === 'BLOCKED' ? 9 : 3,
        cod_total_vnd: 500_000,
        fee_total_vnd: 45_000,
        declared_cod_total_vnd: status === 'BLOCKED' ? 400_000 : 500_000,
        declared_fee_total_vnd: 45_000,
        control_status: status === 'BLOCKED' ? 'MISMATCH' : 'MATCHED',
      },
    ],
    issues:
      status === 'BLOCKED'
        ? [
            { row_number: 4, field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
            {
              row_number: 2,
              field: 'charged_weight_g',
              code: 'DATA_INCOMPLETE',
              severity: 'WARNING',
            },
          ]
        : [
            {
              row_number: 3,
              field: 'charged_weight_g',
              code: 'DATA_INCOMPLETE',
              severity: 'WARNING',
            },
          ],
    issues_truncated: false,
    created_by: CREATED_BY,
    created_at: '2026-12-04T08:00:00.000Z',
    ...over,
  };
}

export const uploadReply = (
  httpStatus: 200 | 201,
  importStatus: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {},
  correlationId = `corr-up-${httpStatus}`
): StubReply => ({
  status: httpStatus,
  json: {
    data: makeUploadPayload(importStatus, over),
    meta: { correlation_id: correlationId },
  },
});

export const validationOk = (
  data: Record<string, unknown>,
  correlationId = 'corr-val-200'
): StubReply => ({
  status: 200,
  json: ok(data, correlationId),
});

export const issuesOk = (
  data: Record<string, unknown>,
  correlationId = 'corr-issues-200'
): StubReply => ({
  status: 200,
  json: ok(data, correlationId),
});

export const errorReply = (
  status: number,
  code: string,
  correlationId: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {}
): StubReply => ({
  status,
  headers,
  json: {
    error: {
      code,
      message: SERVER_TEXT,
      retryable: status === 503,
      ...extra,
    },
    meta: { correlation_id: correlationId },
  },
});
