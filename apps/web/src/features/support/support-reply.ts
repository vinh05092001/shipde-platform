import type { SupportRequestError } from './support-api';
import { randomHex } from './support-command';

export const REPLY_MAX = 5000;

/** The API's rule: 1–5000 code points after NFC, not blank. The text is sent as typed. */
export function replyProblem(message: string): string | null {
  const length = Array.from(message.normalize('NFC')).length;
  if (message.trim() === '' || length > REPLY_MAX) return 'Phản hồi phải từ 1 đến 5000 ký tự.';
  return null;
}

/** Message, Idempotency-Key and request id fixed at send; a retry resends exactly this. */
export interface SupportReplyCommand {
  readonly message: string;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export function createReplyCommand(message: string): SupportReplyCommand | null {
  if (replyProblem(message)) return null;
  return Object.freeze({ message, idempotencyKey: randomHex(), requestId: `web-${randomHex()}` });
}

export interface ReplyOutcome {
  /** Keep the command so "Thử lại" resends the same key and message. */
  keep: boolean;
  /** The reply may already be recorded. */
  uncertain: boolean;
  /** 403: the box locks for this session. */
  locked: boolean;
  /** 409 SUPPORT_REQUEST_RESOLVED: the ticket takes no more replies. */
  resolved: boolean;
}

/**
 * What a failed send (other than 401) proves. Only a 400 or a 409 shows that this key wrote
 * nothing; the API replays a recorded key before it checks a resolved ticket. A 409
 * CONCURRENT_MODIFICATION wrote nothing now but keeps the key, as does a 403 after an uncertain send.
 */
export function replyOutcome(error: SupportRequestError, wasUncertain: boolean): ReplyOutcome {
  const none = { keep: false, uncertain: false, locked: false, resolved: false };
  if (error.kind === 'forbidden') {
    return { ...none, keep: wasUncertain, uncertain: wasUncertain, locked: true };
  }
  if (error.kind === 'rejected') return none;
  if (error.kind === 'conflict') {
    if (error.code === 'SUPPORT_REQUEST_RESOLVED') return { ...none, resolved: true };
    if (error.code === 'CONCURRENT_MODIFICATION') {
      return { ...none, keep: true, uncertain: wasUncertain };
    }
    return none;
  }
  return { ...none, keep: true, uncertain: true };
}
