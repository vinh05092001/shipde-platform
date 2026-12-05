import { CanonicalApiException } from '../auth/auth.service';
import { replyInput } from './support.reply.dto';

const statuses = ['OPEN', 'IN_PROGRESS', 'WAITING_FOR_SHOP', 'RESOLVED'] as const;
export type SupportStatus = (typeof statuses)[number];

function invalid(field: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu đổi trạng thái không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID', message: 'Giá trị không hợp lệ' }]
  );
}

/**
 * PATCH status body (FEAT-SUP-01 A3): exactly `status`, `version` and `reason`. The reason follows
 * the reply rule (1–5000 code points after NFC, not blank), because it is stored as a shop reply.
 */
export function statusInput(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('body');
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body))
    if (key !== 'status' && key !== 'version' && key !== 'reason') invalid(key);
  const status = statuses.find((s) => s === body.status) ?? invalid('status');
  const version = body.version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
    return invalid('version');
  let reason: ReturnType<typeof replyInput>;
  try {
    reason = replyInput({ message: body.reason });
  } catch {
    return invalid('reason');
  }
  return { status, version, reason: reason.message, request_hash: reason.request_hash };
}

/**
 * The reopen reply's own key. It contains a space, which a client Idempotency-Key (visible ASCII
 * without space) never does, so it cannot collide with a reply the shop sent.
 */
export function reopenKey(version: number) {
  return `support reopen v${version}`;
}

/** G03: a shop may reopen a resolved ticket until exactly 14 days after it was resolved. */
export const REOPEN_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export function reopenWindowOpen(resolvedAt: Date | null, now: Date) {
  return resolvedAt !== null && now.getTime() < resolvedAt.getTime() + REOPEN_WINDOW_MS;
}
