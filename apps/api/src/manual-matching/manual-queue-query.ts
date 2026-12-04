import { CanonicalApiException } from '../auth/auth.service';
import { invalidQuery, paging, splitQuery } from '../carrier-statements/statement-read-query';
import { UUID } from './manual-match-input';

/** D10: OPEN is the work list (default); LINKED lists the lines holding an active manual link. */
export type QueueState = 'OPEN' | 'LINKED';

export interface QueueQuery {
  state: QueueState;
  limit: number;
  cursor: string | null;
}

/** D11: a missing, malformed, foreign or out-of-account-scope import is the same 404. */
export function importNotFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy lần nhập bảng kê');
}

/** D11: a BLOCKED import is never matched (FEAT-MAT-01 vocabulary). */
export function importNotStaged(): never {
  throw new CanonicalApiException(
    409,
    'IMPORT_NOT_STAGED',
    'Bảng kê bị chặn, không có dòng nào để khớp thủ công'
  );
}

/** The import id of the path; anything but a UUID is answered like an unknown import (D11). */
export function queueImportId(id: unknown): string {
  if (typeof id !== 'string' || !UUID.test(id)) importNotFound();
  return id.toLowerCase();
}

/**
 * D10: `state`, `limit` and `cursor`, each at most once, read from the raw request target by the
 * FEAT-IMP-04 A2 reader (unknown or repeated keys are 400 naming only the field).
 */
export function queueQuery(url: string): QueueQuery {
  const q = splitQuery(url, ['state', 'limit', 'cursor']);
  const state = q.get('state') ?? 'OPEN';
  if (state !== 'OPEN' && state !== 'LINKED') invalidQuery('state', 'INVALID_FORMAT');
  return { state, ...paging(q) };
}

/** D10: the cursor is bound to the listing kind, the shop, the import and the state. */
export function queueBinding(merchantId: string, importId: string, state: QueueState) {
  return ['match-queue', merchantId.toLowerCase(), importId, state];
}
