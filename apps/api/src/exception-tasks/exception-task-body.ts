import type { IncomingMessage, ServerResponse } from 'node:http';
import { hasDuplicateKey } from '../carrier-address-mapping/mapping-snapshot';
import { isJsonMediaType } from '../shipment-drafts/shipment-draft-body-parser';
import { sendError } from '../shipment-drafts/shipment-draft-http';

export const EXCEPTIONS_PATH = '/api/v1/exceptions';
/** An assignment body is one UUID and one integer; 4 KiB is many times that. */
export const ASSIGNMENT_BODY_LIMIT = 4 * 1024;
/** The assignment pathname below the mount point, as Express matches it (case-insensitive, optional slash). */
const ASSIGNMENT = /^\/[^/]+\/assignment\/?$/i;
/** The full assignment target, with optional absolute-form origin. Groups: prefix, case id, rest. */
const ASSIGNMENT_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/exceptions\/)([^/?#]+)(\/assignment\/?(?:[?#].*)?)$/is;
const INTEGER = /^-?(?:0|[1-9]\d*)$/;
const DECIMAL = /^\d+$/;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };
type UrlRequest = { url?: string };
export type BodyProblem =
  | 'too_large'
  | 'not_json'
  | 'invalid_json'
  | 'duplicate_key'
  | 'not_integer';

const MESSAGES: Record<BodyProblem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
  invalid_json: 'Nội dung JSON không hợp lệ',
  duplicate_key: 'Nội dung JSON có khóa lặp lại',
  not_integer: 'Số trong nội dung phải là số nguyên',
};

class NotInteger extends Error {}

/**
 * Parses an assignment body strictly (D7). JSON.parse keeps only the last of a repeated key and turns
 * `1.0` or `1e0` into 1, so a hidden value or a rounded version would pass validation unseen; both
 * are rejected. Every number in this body must be written as a plain integer.
 */
export function parseAssignmentBody(text: string): { value: unknown } | { problem: BodyProblem } {
  let value: unknown;
  try {
    value = JSON.parse(text, (_key, v: unknown, context?: { source?: string }) => {
      if (typeof v === 'number' && !INTEGER.test(context?.source ?? '')) throw new NotInteger();
      return v;
    });
  } catch (err) {
    return { problem: err instanceof NotInteger ? 'not_integer' : 'invalid_json' };
  }
  return hasDuplicateKey(text) ? { problem: 'duplicate_key' } : { value };
}

function reject(req: BodyRequest, res: ServerResponse, problem: BodyProblem) {
  req.resume();
  const message = MESSAGES[problem];
  // The submitted text is never echoed.
  sendError(req, res, problem === 'too_large' ? 413 : 400, {
    code: problem === 'too_large' ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message,
    retryable: false,
    fields: [{ field: 'body', code: problem.toUpperCase(), message }],
  });
}

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its own bare
 * 400. Such a segment is replaced by a fixed non-UUID value, so the guards answer 401/403 first and
 * the service then gives the canonical 404 (D7). The raw value is never kept.
 */
export function rewriteAssignmentPath(url: string): string {
  const m = ASSIGNMENT_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}invalid${m[3]}`;
}

function readBody(req: BodyRequest, res: ServerResponse, next: () => void) {
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  const fail = (problem: BodyProblem) => {
    if (done) return;
    done = true;
    chunks.length = 0;
    reject(req, res, problem);
  };
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size > ASSIGNMENT_BODY_LIMIT) return fail('too_large');
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (done) return;
    let text: string;
    try {
      text = UTF8.decode(Buffer.concat(chunks));
    } catch {
      return fail('invalid_json');
    }
    const parsed = parseAssignmentBody(text);
    if ('problem' in parsed) return fail(parsed.problem);
    done = true;
    req.body = parsed.value;
    next();
  });
  req.on('error', () => fail('invalid_json'));
}

/**
 * Route-scoped reader for POST /exceptions/{id}/assignment, registered before the global JSON parser:
 * it consumes the body, so that parser never sees it, and answers a malformed, duplicate-key,
 * non-integer, non-JSON, compressed (even empty) or oversized body in the canonical envelope. Other routes under
 * /exceptions pass untouched. Content-Length is read as a decimal (`00` is an empty body).
 */
export function registerExceptionTaskParsers(app: { use: (...args: any[]) => unknown }): void {
  app.use(function exceptionAssignmentPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteAssignmentPath(req.url);
    next();
  });
  app.use(
    EXCEPTIONS_PATH,
    function exceptionAssignmentBody(req: BodyRequest, res: ServerResponse, next: () => void) {
      // Express's pathname: an absolute-form target keeps its origin in req.url but not in req.path.
      if (req.method !== 'POST' || !ASSIGNMENT.test(req.path ?? '')) return next();
      const raw = req.headers['content-length'];
      const chunked = req.headers['transfer-encoding'] !== undefined;
      const length = typeof raw === 'string' && DECIMAL.test(raw) ? Number(raw) : NaN;
      if (!chunked && raw !== undefined && Number.isNaN(length))
        return reject(req, res, 'invalid_json');
      // A declared oversize body is 413 first, whatever its coding (D7, AC-EXC-03-05).
      if (length > ASSIGNMENT_BODY_LIMIT) return reject(req, res, 'too_large');
      // A content coding is refused even on an empty body: the global parser would try to inflate it
      // and answer outside the canonical envelope.
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (encoding !== 'identity') return reject(req, res, 'not_json');
      if (!chunked && !(length > 0)) return next();
      if (!isJsonMediaType(req.headers['content-type'])) return reject(req, res, 'not_json');
      readBody(req, res, next);
    }
  );
}
