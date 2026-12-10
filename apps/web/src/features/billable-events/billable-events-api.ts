import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type BillableEventsRecordResult = components['schemas']['BillableEventsRecordResult'];

export type BillableEventsApiResult =
  | { ok: true; data: BillableEventsRecordResult; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'conflict' | 'validation' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
      retryable: boolean;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export function validateStatementId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Vui lòng nhập mã bảng kê HVC.';
  if (!isUuid(trimmed)) return 'Mã bảng kê HVC không đúng định dạng. Sao chép lại mã từ bảng kê.';
  return null;
}

export function decodeBillableEventsResult(raw: unknown): BillableEventsRecordResult {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'statement_id',
      'billed_waybills',
      'already_billed_waybills',
      'not_billable_rows',
      'recorded',
    ]) ||
    !isUuidString(raw.statement_id) ||
    !isNonNegInt(raw.billed_waybills) ||
    !isNonNegInt(raw.already_billed_waybills) ||
    !isNonNegInt(raw.not_billable_rows) ||
    !isNonNegInt(raw.recorded)
  ) {
    throw new Error('invalid billable events result');
  }
  if (raw.recorded > raw.billed_waybills) {
    throw new Error('recorded cannot exceed billed_waybills');
  }
  return {
    statement_id: raw.statement_id,
    billed_waybills: raw.billed_waybills,
    already_billed_waybills: raw.already_billed_waybills,
    not_billable_rows: raw.not_billable_rows,
    recorded: raw.recorded,
  };
}

/** Body-free POST per FEAT-BIL-01 D8: omits Content-Type and body. */
export async function recordStatementBillableEvents(
  token: string,
  statementId: string,
  signal?: AbortSignal
): Promise<BillableEventsApiResult> {
  const url = `${API_BASE}/api/v1/billing/carrier-statements/${encodeURIComponent(statementId.trim())}/billable-events`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: null, retryable: true };
    }

    if (response.ok) {
      if (
        !isObject(body) ||
        !closed(body, ['data', 'meta']) ||
        !isObject(body.meta) ||
        !closed(body.meta, ['correlation_id']) ||
        typeof body.meta.correlation_id !== 'string'
      ) {
        return { ok: false, kind: 'server', code: null, correlationId: null, retryable: false };
      }
      const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
      try {
        return {
          ok: true,
          data: decodeBillableEventsResult(body.data),
          correlationId: cid,
        };
      } catch {
        return { ok: false, kind: 'server', code: null, correlationId: cid, retryable: false };
      }
    }

    const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
    const err = isObject(body) && isObject(body.error) ? body.error : null;
    const correlationId =
      meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
        ? meta.correlation_id
        : null;
    const code = err && typeof err.code === 'string' ? err.code : null;
    const retryable = Boolean(err && err.retryable === true);

    if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
    if (response.status === 403) return { ok: false, kind: 'forbidden', correlationId };
    if (response.status === 404) return { ok: false, kind: 'not_found', correlationId };
    if (response.status === 409) {
      return { ok: false, kind: 'conflict', code, correlationId, retryable };
    }
    if (response.status === 400) {
      return { ok: false, kind: 'validation', code, correlationId, retryable: false };
    }
    return {
      ok: false,
      kind: 'server',
      code,
      correlationId,
      retryable: response.status >= 500 || retryable,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}
