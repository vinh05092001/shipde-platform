import { sessionFetch as fetch } from '@/lib/session-transport';
import { correlationOf, decodeCommand, type CreateCommand } from './create-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** The carrier waybill pattern of ShipmentCreateSettleInput (same as the API). */
const WAYBILL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** ShipmentCreateSettleInput: the attempt on screen and what the carrier confirmed. */
export interface SettleBody {
  attempt: number;
  outcome: 'CREATED' | 'NOT_CREATED';
  waybill_code: string | null;
}

/**
 * Decided from the status line and the error code alone; server text is never shown (D21).
 * `changed`: someone settled or moved the command first. `unknown`: the settle may be recorded.
 */
export type SettleFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'rejected'
  | 'waybill_invalid'
  | 'changed'
  | 'unknown';

export class SettleError extends Error {
  constructor(
    readonly kind: SettleFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'SettleError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * D20: the body for the command on screen, or null when CREATED lacks a well-formed waybill (then
 * nothing is sent). Surrounding spaces are dropped; NOT_CREATED never carries a waybill.
 */
export function settleBody(
  command: CreateCommand,
  outcome: SettleBody['outcome'],
  waybill: string
): SettleBody | null {
  if (outcome === 'NOT_CREATED') return { attempt: command.attempt, outcome, waybill_code: null };
  const code = waybill.trim();
  return WAYBILL.test(code) ? { attempt: command.attempt, outcome, waybill_code: code } : null;
}

/** D21: the recorded command is exactly the settle that was sent, at its attempt. */
export function settledAs(command: CreateCommand, body: SettleBody): boolean {
  if (command.attempt !== body.attempt) return false;
  return body.outcome === 'CREATED'
    ? command.status === 'CREATED' && command.waybill_code === body.waybill_code
    : command.status === 'CREATE_FAILED' && command.failure_code === 'CONFIRMED_NOT_CREATED';
}

/** The failure kind of a non-2xx answer (settleShipmentCreate responses). */
export function settleFailureOf(status: number, body: unknown, cid: string | null): SettleError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const fields: unknown[] = Array.isArray(error?.fields) ? error.fields : [];
  if (status === 401) return new SettleError('unauthenticated', cid);
  if (status === 403) return new SettleError('forbidden', cid);
  if (status === 404) return new SettleError('not_found', cid);
  if (status === 400) {
    const waybill = fields.some((f) => isRecord(f) && f.field === 'waybill_code');
    return new SettleError(waybill ? 'waybill_invalid' : 'rejected', cid);
  }
  if (status === 409) return new SettleError('changed', cid);
  return new SettleError('unknown', cid);
}

/**
 * POST settleShipmentCreate for the command on screen. A 200 that is this command but another
 * outcome is `changed`; a lost connection or an undecodable 200 is `unknown`; an abort is rethrown.
 */
export async function sendSettle(
  token: string,
  command: CreateCommand,
  settle: SettleBody,
  signal: AbortSignal
): Promise<CreateCommand> {
  let res: Response;
  try {
    const path = `/api/v1/shipment-drafts/${encodeURIComponent(command.draft_id)}/create/reconcile`;
    res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      signal,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(settle),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new SettleError('unknown', null);
  }
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (!res.ok) throw settleFailureOf(res.status, body, cid);
  const sent = { version: command.draft_version, carrier_account_id: command.carrier_account_id };
  const recorded = res.status === 200 ? decodeCommand(body, command.draft_id, sent) : null;
  if (!recorded) throw new SettleError('unknown', cid);
  if (!settledAs(recorded, settle)) throw new SettleError('changed', cid);
  return recorded;
}

/** What a failed settle says; server text is never shown. */
export function settleFailureText(kind: SettleFailure): string {
  const text: Record<SettleFailure, string> = {
    unauthenticated: 'Phiên đăng nhập đã hết hạn.',
    forbidden: 'Bạn không có quyền đối soát vận đơn của bản nháp này (403).',
    not_found: 'Không tìm thấy bản nháp này trong phạm vi của bạn.',
    rejected: 'Yêu cầu đối soát chưa hợp lệ.',
    waybill_invalid: 'Mã vận đơn không hợp lệ; kiểm tra lại mã hãng đã cấp.',
    changed:
      'Lệnh tạo vận đơn vừa được đối soát hoặc đã đổi ở nơi khác; đang tải lại trạng thái mới nhất.',
    unknown:
      'Không nhận được kết quả rõ ràng. Kết quả đối soát có thể đã được ghi; chỉ gửi lại đúng kết quả đã chọn.',
  };
  return text[kind];
}
