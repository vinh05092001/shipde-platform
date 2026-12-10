import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CarrierStatementImport } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const PATH = '/api/v1/carrier-statements/imports';

/** The frozen request body: a retry resends exactly these bytes (D33). */
export interface StatementUploadBody {
  readonly carrier_account_id: string;
  readonly file_name: string;
  readonly content: string;
}

export type FailureKind = 'session' | 'forbidden' | 'invalid' | 'too-large' | 'unknown';
export interface UploadFailure {
  ok: false;
  kind: FailureKind;
  /** `field:code` pairs of a 400, well-formed codes only; never server text. */
  fields: string[];
  correlationId: string | null;
}
export type UploadResult =
  | { ok: true; duplicate: boolean; data: CarrierStatementImport; correlationId: string | null }
  | UploadFailure;

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SHA256 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
export const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const FIELD = /^[a-z][a-z0-9_]{0,63}$/;
const TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

export const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
export const isInt = (v: unknown, min: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;
export const oneOf = (v: unknown, list: readonly string[]) =>
  typeof v === 'string' && list.includes(v);
export const closed = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
export function isTime(v: unknown) {
  const m = typeof v === 'string' ? TIME.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

const BATCH_KEYS =
  'batch_ref line_count cod_total_vnd fee_total_vnd declared_cod_total_vnd declared_fee_total_vnd control_status'.split(
    ' '
  );
const ISSUE_KEYS = ['row_number', 'field', 'code', 'severity'] as const;
const IMPORT_KEYS =
  'id carrier_account_id revision status file_name file_size_bytes file_sha256 mapping_version normalization_version line_count error_line_count warning_line_count batches issues issues_truncated created_by created_at'.split(
    ' '
  );

export const isBatch = (v: unknown) =>
  isObject(v) &&
  closed(v, BATCH_KEYS) &&
  typeof v.batch_ref === 'string' &&
  v.batch_ref !== '' &&
  isInt(v.line_count, 1) &&
  isInt(v.cod_total_vnd, 0) &&
  isInt(v.fee_total_vnd, 0) &&
  (v.declared_cod_total_vnd === null || isInt(v.declared_cod_total_vnd, 0)) &&
  (v.declared_fee_total_vnd === null || isInt(v.declared_fee_total_vnd, 0)) &&
  oneOf(v.control_status, ['MATCHED', 'MISMATCH', 'UNVERIFIABLE']);

const isIssue = (v: unknown) =>
  isObject(v) &&
  closed(v, ISSUE_KEYS) &&
  isInt(v.row_number, 1) &&
  typeof v.field === 'string' &&
  typeof v.code === 'string' &&
  oneOf(v.severity, ['BLOCKING', 'WARNING']);

/** D32: a closed CarrierStatementImport; anything the card cannot fully explain is no answer. */
export function decodeStatementImport(v: unknown): CarrierStatementImport | null {
  if (!isObject(v) || !closed(v, IMPORT_KEYS)) return null;
  const shaped =
    isUuid(v.id) &&
    isUuid(v.carrier_account_id) &&
    isInt(v.revision, 1) &&
    oneOf(v.status, ['STAGED', 'BLOCKED']) &&
    typeof v.file_name === 'string' &&
    isInt(v.file_size_bytes, 1) &&
    typeof v.file_sha256 === 'string' &&
    SHA256.test(v.file_sha256) &&
    isInt(v.mapping_version, 1) &&
    isInt(v.normalization_version, 1) &&
    isInt(v.line_count, 1) &&
    isInt(v.error_line_count, 0) &&
    isInt(v.warning_line_count, 0) &&
    (v.error_line_count as number) + (v.warning_line_count as number) <= (v.line_count as number) &&
    Array.isArray(v.batches) &&
    v.batches.every(isBatch) &&
    Array.isArray(v.issues) &&
    v.issues.every(isIssue) &&
    typeof v.issues_truncated === 'boolean' &&
    isUuid(v.created_by) &&
    isTime(v.created_at);
  return shaped ? (v as unknown as CarrierStatementImport) : null;
}

export function correlationOf(res: Response | null, body: unknown): string | null {
  const meta = isObject(body) && isObject(body.meta) ? body.meta : {};
  const id =
    typeof meta.correlation_id === 'string'
      ? meta.correlation_id
      : (res?.headers.get('x-correlation-id') ?? null);
  return id && SAFE_ID.test(id) ? id : null;
}

export function fieldCodes(body: unknown): string[] {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const fields = Array.isArray(error.fields) ? error.fields : [];
  return fields.flatMap((f) =>
    isObject(f) &&
    typeof f.field === 'string' &&
    FIELD.test(f.field) &&
    typeof f.code === 'string' &&
    CODE.test(f.code)
      ? [`${f.field}:${f.code}`]
      : []
  );
}

const fail = (kind: FailureKind, correlationId: string | null, fields: string[] = []) =>
  ({ ok: false, kind, fields, correlationId }) as const;

/**
 * `POST /carrier-statements/imports` (A1). 201 is a new revision, 200 the stored import of the same
 * file (D32). 409, 5xx, transport loss and any off-contract answer are `unknown`: resending the same
 * body is safe because the same bytes for the same account return the stored import (A1 D10).
 */
export async function uploadStatement(
  token: string,
  body: StatementUploadBody
): Promise<UploadResult> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${PATH}`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch {
    return fail('unknown', null);
  }
  const json: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, json);
  if (res.status === 401) return fail('session', correlationId);
  if (res.status === 403) return fail('forbidden', correlationId);
  if (res.status === 400) return fail('invalid', correlationId, fieldCodes(json));
  if (res.status === 413) return fail('too-large', correlationId);
  if (res.status !== 200 && res.status !== 201) return fail('unknown', correlationId);
  const data =
    isObject(json) && isObject(json.meta) && closed(json, ['data', 'meta'])
      ? decodeStatementImport(json.data)
      : null;
  if (!data) return fail('unknown', correlationId);
  return { ok: true, duplicate: res.status === 200, data, correlationId };
}
