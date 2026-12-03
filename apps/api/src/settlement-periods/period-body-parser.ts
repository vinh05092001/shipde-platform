import type { IncomingMessage, ServerResponse } from 'node:http';
import { hasDuplicateKey } from '../carrier-address-mapping/mapping-snapshot';
import { isJsonMediaType } from '../shipment-drafts/shipment-draft-body-parser';
import { sendError } from '../shipment-drafts/shipment-draft-http';

export const PERIOD_PATH = '/api/v1/audit-periods';
/** A period body is one id and two dates; 4 KiB is many times that. */
export const PERIOD_BODY_LIMIT = 4 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type PeriodRequest = IncomingMessage & { body?: unknown };
type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'duplicate_key';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
  duplicate_key: 'Nội dung JSON có trường bị lặp',
};

function reject(req: PeriodRequest, res: ServerResponse, problem: Problem) {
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

/** Content-Length as a decimal byte count (`00` is empty); anything else is not a length. */
export function contentLength(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  return /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
}

/** Reads the whole body up to the limit, then hands the bytes to `done` (or rejects). */
function readBody(
  req: PeriodRequest,
  res: ServerResponse,
  done: (raw: Buffer) => Problem | undefined,
  next: () => void
) {
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;
  const fail = (problem: Problem) => {
    if (finished) return;
    finished = true;
    chunks.length = 0;
    reject(req, res, problem);
  };
  req.on('data', (chunk: Buffer) => {
    if (finished) return;
    size += chunk.length;
    if (size > PERIOD_BODY_LIMIT) return fail('too_large');
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (finished) return;
    const problem = done(Buffer.concat(chunks));
    if (problem) return fail(problem);
    finished = true;
    next();
  });
  req.on('error', () => fail('invalid_json'));
}

/** Strict JSON: valid UTF-8, parseable and without a repeated key in any object. */
export function parsePeriodBody(raw: Buffer): { body: unknown } | Problem {
  let text: string;
  let body: unknown;
  try {
    text = UTF8.decode(raw);
    body = JSON.parse(text);
  } catch {
    return 'invalid_json';
  }
  return hasDuplicateKey(text) ? 'duplicate_key' : { body };
}

/**
 * A period command target as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, period id, the command plus the rest of the target.
 */
const COMMAND_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/audit-periods\/)([^/?#]+)(\/(?:close|reopen)\/?(?:[?#].*)?)$/is;

/**
 * FEAT-BAT-03 D7: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would
 * become its own non-canonical 400. Such a segment becomes a fixed non-UUID value, so the request
 * still passes the session guards (401/403 first) and then gets the canonical 404.
 */
export function rewritePeriodPath(url: string): string {
  const m = COMMAND_TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}invalid${m[3]}`;
  }
}

/**
 * Route-scoped body reader for /audit-periods (FEAT-BAT-01 D7). Registered in `applyBodyParsers`
 * before the global JSON parser, it consumes every body sent on the path, so that parser never sees
 * one, and answers a malformed, duplicate-key, non-JSON, compressed or oversized body with the
 * canonical envelope (close and reopen bodies too, FEAT-BAT-03). A body sent with a read is drained
 * unparsed. Requests without a body continue
 * untouched; the create validator turns a missing body into a field error.
 */
export function registerPeriodBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function periodPathGuard(req: PeriodRequest, _res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewritePeriodPath(req.url);
    next();
  });
  app.use(
    PERIOD_PATH,
    function periodBodyParser(req: PeriodRequest, res: ServerResponse, next: () => void) {
      const length = contentLength(req.headers['content-length']);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && length === 0) return next();
      if (!chunked && length === null) return next();
      if (length !== null && !(length <= PERIOD_BODY_LIMIT))
        return reject(req, res, Number.isNaN(length) ? 'invalid_json' : 'too_large');
      if (req.method !== 'POST') return readBody(req, res, () => undefined, next);
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
        return reject(req, res, 'not_json');
      readBody(
        req,
        res,
        (raw) => {
          const parsed = parsePeriodBody(raw);
          if (typeof parsed === 'string') return parsed;
          req.body = parsed.body;
          return undefined;
        },
        next
      );
    }
  );
}
