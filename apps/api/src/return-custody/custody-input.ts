import { CanonicalApiException } from '../auth/auth.service';

/** Canonical lowercase UUID, the form ids are stored and compared in. */
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const QUERY_KEYS = new Map([
  ['page', true],
  ['page_size', true],
  ['as_of_seq', true],
]);
/** Largest `seq` the INTEGER column holds. */
const MAX_SEQ = 2147483647;
const BODY_KEYS = new Map([['to_user_id', true]]);

export type CustodyQuery = { page: number; page_size: number; as_of_seq?: number };
/** What the route-scoped body reader found wrong; raised only after authorization (D6). */
export type BodyProblem =
  | 'TOO_LONG'
  | 'INVALID_JSON'
  | 'NOT_JSON'
  | 'NOT_ALLOWED'
  | 'DUPLICATE_KEY';

export function returnNotFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy hồ sơ hàng hoàn');
}

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu chuỗi giám sát hàng hoàn không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

/** D6: any path id that is not a UUID names no return of this shop, so it is the canonical 404. */
export function returnId(raw: unknown): string {
  const id = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (!UUID.test(id)) returnNotFound();
  return id;
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  // Type first: a repeated parameter arrives as an array and never reaches the pattern.
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/**
 * Closed key set; page 1–100000 (default 1), page_size 1–200 (default 50) and the optional paging
 * anchor `as_of_seq` 1–2147483647 (D11).
 */
export function custodyQuery(query: Record<string, unknown>): CustodyQuery {
  if (Object.keys(query).some((key) => !QUERY_KEYS.has(key))) invalid('query', 'UNKNOWN_FIELD');
  const out: CustodyQuery = {
    page: positive(query.page, 1, 100000, 'page'),
    page_size: positive(query.page_size, 50, 200, 'page_size'),
  };
  const raw = query.as_of_seq;
  if (raw !== undefined) {
    const n = typeof raw === 'string' && /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : 0;
    if (n < 1 || n > MAX_SEQ) invalid('as_of_seq');
    out.as_of_seq = n;
  }
  return out;
}

/** The canonical 400 (413 when too long) for a body problem; the submitted text is never echoed. */
export function bodyRejected(problem: BodyProblem): never {
  const tooLong = problem === 'TOO_LONG';
  const message = 'Nội dung yêu cầu không hợp lệ';
  throw new CanonicalApiException(
    tooLong ? 413 : 400,
    tooLong ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message,
    false,
    undefined,
    [{ field: 'body', code: problem, message }]
  );
}

/** Closed body `{ to_user_id }`: the staff member who takes the return over (D3). */
export function handoverBody(body: unknown): { to_user_id: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body', 'INVALID_TYPE');
  if (Object.keys(body).some((key) => !BODY_KEYS.has(key))) invalid('body', 'UNKNOWN_FIELD');
  const raw = (body as { to_user_id?: unknown }).to_user_id;
  if (raw === undefined) invalid('to_user_id', 'REQUIRED');
  const id = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (!UUID.test(id)) invalid('to_user_id');
  return { to_user_id: id };
}

/** Idempotency-Key header: 16–128 code points, never trimmed or echoed (BR-IDEM-01). */
export function handoverKey(key: unknown): string {
  const length = typeof key === 'string' ? [...key].length : 0;
  if (typeof key !== 'string' || !key.trim() || length < 16 || length > 128)
    invalid('Idempotency-Key', 'INVALID');
  return key;
}
