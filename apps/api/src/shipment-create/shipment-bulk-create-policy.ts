import { createHash } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import type {
  ShipmentBulkCreateRow,
  ShipmentBulkCreateRowError,
  ShipmentBulkCreateSummary,
  ShipmentCreateCommand as CommandView,
} from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

/** Rows per request; each row may wait on a carrier deadline, so a batch stays small (D3). */
export const BULK_CREATE_MAX_ROWS = 20;
/** Rows per background job (A2 D9); the 16 KiB route body limit holds about 150 rows. */
export const BULK_JOB_MAX_ROWS = 100;
/** Rows sent at the same time; each row is its own FEAT-SHP-02 command (D3). */
export const BULK_CREATE_CONCURRENCY = 4;
const BODY_KEYS = new Set(['rows']);
const ROW_KEYS = new Set(['draft_id', 'version', 'carrier_account_id']);
const MAX_VERSION = 2_147_483_647;

export type BulkRowInput = { draft_id: string; version: number; carrier_account_id: string };

/**
 * Parses POST /shipment-drafts/bulk-create. Every problem in every row is listed and nothing is
 * sent when any row is malformed or a draft repeats (D2): validation is all or nothing, execution is
 * per row.
 */
export function bulkCreateInput(raw: unknown, max = BULK_CREATE_MAX_ROWS): BulkRowInput[] {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!body) fail('body', 'Phải là một đối tượng JSON');
  const read = (body ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(read).filter((k) => !BODY_KEYS.has(k)))
    fail(key, 'Trường không được hỗ trợ', 'UNKNOWN_FIELD');
  const rows = read.rows;
  if (body && (!Array.isArray(rows) || rows.length < 1 || rows.length > max))
    fail('rows', `Cần từ 1 đến ${max} dòng`);
  const out: BulkRowInput[] = [];
  const seen = new Set<string>();
  (Array.isArray(rows) && rows.length <= max ? rows : []).forEach((item: unknown, i) => {
    const at = `rows[${i}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item))
      return fail(at, 'Phải là một đối tượng JSON');
    const row = item as Record<string, unknown>;
    for (const key of Object.keys(row).filter((k) => !ROW_KEYS.has(k)))
      fail(`${at}.${key}`, 'Trường không được hỗ trợ', 'UNKNOWN_FIELD');
    const { draft_id, version, carrier_account_id } = row;
    const versionOk =
      typeof version === 'number' &&
      Number.isSafeInteger(version) &&
      version >= 1 &&
      version <= MAX_VERSION;
    const fractional =
      typeof version === 'number' && Number.isFinite(version) && !Number.isInteger(version);
    if (!versionOk)
      fail(
        `${at}.version`,
        'Phải là số nguyên từ 1 đến 2147483647',
        fractional ? 'NON_INTEGER_NUMBER' : 'INVALID'
      );
    if (!isUuid(carrier_account_id)) fail(`${at}.carrier_account_id`, 'Phải là UUID');
    if (!isUuid(draft_id)) return fail(`${at}.draft_id`, 'Phải là UUID');
    const id = draft_id.toLowerCase();
    if (seen.has(id)) fail(`${at}.draft_id`, 'Bản nháp đã có ở một dòng trước', 'DUPLICATE_DRAFT');
    seen.add(id);
    if (versionOk && isUuid(carrier_account_id))
      out.push({
        draft_id: id,
        version: version as number,
        carrier_account_id: carrier_account_id.toLowerCase(),
      });
  });
  if (errors.length)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Danh sách tạo vận đơn chưa hợp lệ',
      false,
      'FIX_FIELDS',
      errors
    );
  return out;
}

/**
 * The Idempotency-Key of a row's create command: derived from the server's batch id and the row's
 * position, so a replay of the batch replays every row's command and never starts a second one (D1).
 */
export function rowKey(batch_id: string, index: number): string {
  return `bulk-${batch_id}-${index}`;
}

/** The row command key of a background job (A2 D9); never equal to an A1 row key. */
export function jobRowKey(job_id: string, index: number): string {
  return `bulkjob-${job_id}-${index}`;
}

/** SHA-256 of the normalised rows in order: the same rows give the same hash (D5). */
export function rowsHash(rows: BulkRowInput[]): string {
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

const str = (value: unknown): value is string => typeof value === 'string';
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_VERSION;

/**
 * A row's canonical refusal, rebuilt from known keys only (never a submitted value). Null when the
 * failure is not a well-formed 4xx: the row's state was not confirmed (D4).
 */
export function rowError(error: unknown): ShipmentBulkCreateRowError | null {
  if (!(error instanceof HttpException)) return null;
  const status = error.getStatus();
  if (status < 400 || status >= 500) return null;
  const e = (error.getResponse() as { error?: Record<string, unknown> } | null)?.error;
  if (!e || typeof e !== 'object' || !str(e.code) || !str(e.message)) return null;
  if (typeof e.retryable !== 'boolean') return null;
  const fields = Array.isArray(e.fields)
    ? (e.fields as Record<string, unknown>[])
        .filter((f) => f && str(f.field) && str(f.code))
        .map((f) => ({ field: f.field as string, code: f.code as string }))
    : [];
  const login = status === 401 && e.code === 'SESSION_INVALID';
  return {
    status,
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    next_action: login ? 'LOGIN' : str(e.next_action) ? e.next_action : null,
    fields,
    current_version: isVersion(e.current_version) ? e.current_version : null,
  };
}

const NOT_CONFIRMED: ShipmentBulkCreateRowError = {
  status: 503,
  code: 'ROW_NOT_CONFIRMED',
  message: 'Chưa xác nhận được kết quả dòng này; gửi lại cùng yêu cầu để biết kết quả',
  retryable: true,
  next_action: 'REPEAT_BATCH',
  fields: [],
  current_version: null,
};

export function commandRow(index: number, draft_id: string, command: CommandView) {
  return { index, draft_id, outcome: 'COMMAND', command, error: null } as ShipmentBulkCreateRow;
}

/**
 * A row whose create threw. `sent` says whether the row's key already names a FEAT-SHP-02 command
 * (null: the lookup itself failed). REJECTED promises nothing was sent (D4), so a refusal is
 * REJECTED only when no command exists under the row's key; a refusal on a replay of a sent row
 * (e.g. the account grant was lost before reconcile) is NOT_CONFIRMED and keeps the refusal so
 * the operator sees why the row cannot be followed up. Anything else is ROW_NOT_CONFIRMED.
 */
export function failedRow(
  index: number,
  draft_id: string,
  error: unknown,
  sent: boolean | null
): ShipmentBulkCreateRow {
  const refusal = rowError(error);
  const rejected = refusal !== null && sent === false;
  return {
    index,
    draft_id,
    outcome: rejected ? 'REJECTED' : 'NOT_CONFIRMED',
    command: null,
    error: (sent === null ? null : refusal) ?? NOT_CONFIRMED,
  };
}

/** Counts every row exactly once, by its outcome and, for a command, by its status. */
export function summarize(rows: ShipmentBulkCreateRow[]): ShipmentBulkCreateSummary {
  const sum: ShipmentBulkCreateSummary = {
    total: rows.length,
    created: 0,
    create_failed: 0,
    outcome_unknown: 0,
    creating: 0,
    rejected: 0,
    not_confirmed: 0,
  };
  for (const row of rows) {
    if (row.outcome === 'REJECTED') sum.rejected++;
    else if (row.outcome === 'NOT_CONFIRMED') sum.not_confirmed++;
    else if (row.command?.status === 'CREATED') sum.created++;
    else if (row.command?.status === 'CREATE_FAILED') sum.create_failed++;
    else if (row.command?.status === 'CREATING') sum.creating++;
    else sum.outcome_unknown++;
  }
  return sum;
}

/** Runs `work` over every item with at most `limit` running; results keep the input order. */
export async function inPool<T, R>(
  items: T[],
  limit: number,
  work: (item: T, i: number) => Promise<R>
) {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}
