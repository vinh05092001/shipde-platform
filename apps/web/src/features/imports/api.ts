import { sessionFetch as fetch } from '@/lib/session-transport';
import { ImportStatus } from '@shipde/contracts';
import { capabilityOffOf, type CapabilityOff } from '@/features/shop-entitlements/capability-off';
import type { FrozenUploadCommand, ImportRequestError, ImportResult } from './import-state';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const CORRELATION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMPORT_STATUSES: readonly string[] = Object.values(ImportStatus);

/** Called with the HTTP status as soon as the status line arrives, before any body read. */
export type StatusListener = (status: number) => void;

type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
// Hours 00-23, minutes and seconds 00-59 (no leap second 60), offset Z or +/-hh:mm in range.
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;
/** RFC 3339 date-time with a real calendar date and no leap second (`format: date-time`). */
export const isDateTime = (value: unknown): value is string => {
  const m = typeof value === 'string' ? DATE_TIME.exec(value) : null;
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};

/** Keeps only a well-formed code, field codes and correlation id; drops all server text. */
export function toImportRequestError(
  status: number | undefined,
  body: unknown,
  malformed = false
): ImportRequestError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : {};
  const fields = Array.isArray(error.fields) ? error.fields : [];
  const code = (value: unknown) =>
    typeof value === 'string' && ERROR_CODE.test(value) ? value : undefined;
  const corr = meta.correlation_id;
  const capability = status === 403 ? capabilityOffOf(body) : null;
  return Object.freeze({
    isImportRequestError: true as const,
    status,
    code: code(error.code),
    fieldCodes: fields.flatMap((f) => (isRecord(f) && code(f.code) ? [f.code as string] : [])),
    correlationId: typeof corr === 'string' && CORRELATION_ID_RE.test(corr) ? corr : undefined,
    malformed: malformed || undefined,
    ...(capability ? { capability } : {}),
  });
}

/** Any thrown value as a safe ImportRequestError (unknown throws count as network failures). */
export function asImportRequestError(value: unknown): ImportRequestError {
  return isRecord(value) && value.isImportRequestError === true
    ? (value as unknown as ImportRequestError)
    : toImportRequestError(undefined, null);
}

/** Sends one request with the bearer token; reports the status line before any body read. */
export async function request(
  path: string,
  init: RequestInit,
  token: string | undefined,
  onStatus: StatusListener
) {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers, cache: 'no-store' });
  } catch {
    throw toImportRequestError(undefined, null);
  }
  onStatus(res.status);
  return res;
}

export async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Strict ImportSummary decoding: any off-contract field makes the whole answer an error. */
export function decodeImportResult(
  value: unknown,
  templateType: FrozenUploadCommand['body']['template_type'] = 'branches'
): ImportResult | null {
  if (!isRecord(value)) return null;
  const v = value;
  const valid =
    typeof v.id === 'string' &&
    UUID_RE.test(v.id) &&
    typeof v.merchant_id === 'string' &&
    UUID_RE.test(v.merchant_id) &&
    v.template_type === templateType &&
    isText(v.file_name) &&
    isCount(v.file_size) &&
    isText(v.file_hash) &&
    isText(v.mime_type) &&
    typeof v.status === 'string' &&
    IMPORT_STATUSES.includes(v.status) &&
    isCount(v.revision) &&
    v.revision >= 1 &&
    [v.total_rows, v.valid_rows, v.error_rows, v.warning_rows].every(isCount) &&
    isDateTime(v.created_at) &&
    isDateTime(v.updated_at);
  if (!valid) return null;
  return Object.freeze({
    file_name: v.file_name as string,
    status: v.status as ImportStatus,
    revision: v.revision as number,
    total_rows: v.total_rows as number,
    valid_rows: v.valid_rows as number,
    error_rows: v.error_rows as number,
    warning_rows: v.warning_rows as number,
  });
}

/** ImportDetailResponse: { success: true, data: { import, mapping, preview_rows, revisions }, meta }. */
function decodeDetail(
  status: number,
  body: unknown,
  templateType: FrozenUploadCommand['body']['template_type']
): ImportResult {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : {};
  const data =
    isRecord(body) && body.success === true && typeof meta.correlation_id === 'string'
      ? body.data
      : null;
  const result =
    isRecord(data) &&
    Array.isArray(data.mapping) &&
    Array.isArray(data.preview_rows) &&
    Array.isArray(data.revisions)
      ? decodeImportResult(data.import, templateType)
      : null;
  if (!result) throw toImportRequestError(status, body, true);
  return result;
}

export async function uploadBranchImport(
  command: FrozenUploadCommand,
  onStatus: StatusListener
): Promise<{ duplicate: boolean; result: ImportResult }> {
  const res = await request(
    '/api/v1/imports/upload',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.idempotencyKey },
      body: JSON.stringify(command.body),
    },
    command.owner?.token,
    onStatus
  );
  const body = await readJson(res);
  if (res.status === 200 || res.status === 202) {
    return {
      duplicate: res.status === 200,
      result: decodeDetail(res.status, body, command.body.template_type),
    };
  }
  throw toImportRequestError(res.status, body, res.ok);
}
