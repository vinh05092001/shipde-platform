import { call, isRecord, SupportRequestError } from './support-api';
import { isUuid } from './support-command';

export const REOPEN_REASON_MAX = 5000;

export interface SupportReopenCommand {
  version: number;
  reason: string;
  requestId: string;
}

export interface SupportReopened {
  id: string;
  status: 'OPEN';
  version: number;
  resolved_at: null;
  reply_id: string;
  correlationId: string;
}

/** Validates reopen reason per FEAT-SUP-01 A3 (1–5000 Unicode code points after NFC, non-blank). */
export function reopenReasonProblem(raw: string): string | null {
  const nfc = raw.normalize('NFC');
  if (nfc.trim().length === 0) {
    return `Lý do mở lại yêu cầu phải từ 1 đến ${REOPEN_REASON_MAX} ký tự.`;
  }
  const codePoints = [...nfc].length;
  if (codePoints > REOPEN_REASON_MAX) {
    return `Lý do mở lại yêu cầu phải từ 1 đến ${REOPEN_REASON_MAX} ký tự.`;
  }
  return null;
}

export function createReopenCommand(
  version: number,
  rawReason: string
): SupportReopenCommand | null {
  if (!Number.isSafeInteger(version) || version < 1) return null;
  if (reopenReasonProblem(rawReason)) return null;
  const reason = rawReason.normalize('NFC');
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return {
    version,
    reason,
    requestId: `web-reopen-${suffix}`,
  };
}

/** Strict decode of PATCH /api/v1/support/requests/{id}/status 200 payload (SupportStatusChanged). */
export function parseReopenResponse(
  body: unknown,
  ticketId: string,
  previousVersion: number,
  correlationId: string
): SupportReopened | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  const data = body.data;
  if (!isUuid(data.id) || data.id.toLowerCase() !== ticketId.toLowerCase()) return null;
  if (data.status !== 'OPEN') return null;
  if (data.version !== previousVersion + 1) return null;
  if (data.resolved_at !== null) return null;
  if (!isUuid(data.reply_id)) return null;
  return {
    id: data.id,
    status: 'OPEN',
    version: data.version,
    resolved_at: null,
    reply_id: data.reply_id,
    correlationId,
  };
}

/** PATCH /api/v1/support/requests/{id}/status — reopens a RESOLVED ticket within 14 days (A3). */
export async function patchReopenSupportRequest(
  token: string,
  ticketId: string,
  command: SupportReopenCommand,
  signal: AbortSignal
): Promise<SupportReopened> {
  const { status, body, correlationId } = await call(
    `/support/requests/${encodeURIComponent(ticketId)}/status`,
    {
      method: 'PATCH',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        status: 'OPEN',
        version: command.version,
        reason: command.reason,
      }),
    },
    command.requestId
  );
  if (status !== 200) {
    throw new SupportRequestError('unavailable', correlationId);
  }
  const reopened = parseReopenResponse(body, ticketId, command.version, correlationId);
  if (!reopened) {
    throw new SupportRequestError('unavailable', correlationId);
  }
  return reopened;
}
