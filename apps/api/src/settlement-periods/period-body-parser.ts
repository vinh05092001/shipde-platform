import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { isJsonMediaType, jsonProblem } from '../shipment-drafts/shipment-draft-body-parser';

export const PERIOD_PATH = '/api/v1/audit-periods';
/** A period body is one id and two dates; 4 KiB is many times that. */
export const PERIOD_BODY_LIMIT = 4 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type PeriodRequest = IncomingMessage & { body?: unknown };
type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'duplicate_key' | 'non_integer_number';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
  duplicate_key: 'Nội dung JSON có trường bị lặp',
  non_integer_number: 'Mọi số phải là số nguyên, không có phần thập phân hoặc số mũ',
};

/**
 * The problem a body reader found, kept until the route has run its session and shop checks
 * (FEAT-BAT-01 D6, FEAT-BAT-02 D5: a session without a shop is 403 before any body check).
 */
const deferred = new WeakMap<IncomingMessage, Problem>();

/** Drains the rest of the body unbuffered, then lets the guards and the route decide first. */
function defer(req: PeriodRequest, problem: Problem, next: () => void) {
  deferred.set(req, problem);
  if (req.readableEnded || req.errored) return next();
  let called = false;
  const once = () => {
    if (called) return;
    called = true;
    next();
  };
  req.on('end', once);
  req.on('error', once);
  req.resume();
}

/**
 * Called by every /audit-periods handler after its 403 check: a body the reader refused becomes the
 * canonical 400/413 here (the submitted text is never echoed); otherwise the parsed body.
 */
export function periodBody(req: IncomingMessage & { body?: unknown }): unknown {
  const problem = deferred.get(req);
  if (!problem) return req.body;
  const message = MESSAGES[problem];
  const tooLarge = problem === 'too_large';
  throw new CanonicalApiException(
    tooLarge ? 413 : 400,
    tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message,
    false,
    undefined,
    [{ field: 'body', code: problem.toUpperCase(), message }]
  );
}

/** Content-Length as a decimal byte count (`00` is empty); anything else is not a length. */
export function contentLength(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  return /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
}

/** Reads the whole body up to the limit, then hands the bytes to `done` (or defers its problem). */
function readBody(
  req: PeriodRequest,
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
    defer(req, problem, next);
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

/**
 * Strict JSON: valid UTF-8, parseable, without a repeated key in any object and without a number
 * literal whose fraction or exponent JSON.parse would round to an integer (`1e3`, `5.0`; the
 * settlement batch amounts, FEAT-BAT-02 D7).
 */
export function parsePeriodBody(raw: Buffer): { body: unknown } | Problem {
  let text: string;
  let body: unknown;
  try {
    text = UTF8.decode(raw);
    body = JSON.parse(text);
  } catch {
    return 'invalid_json';
  }
  return jsonProblem(text) ?? { body };
}

/**
 * FEAT-BAT-02 D7: an undecodable path segment (`%FF`) would become Express's own 400. Replace it
 * with a fixed non-UUID, so the guards run first and the handler answers the canonical 404.
 */
export function rewritePeriodPath(url: string): string {
  const cut = url.search(/[?#]/);
  const path = cut < 0 ? url : url.slice(0, cut);
  const safe = path
    .split('/')
    .map((segment) => {
      try {
        decodeURIComponent(segment);
        return segment;
      } catch {
        return 'invalid';
      }
    })
    .join('/');
  return cut < 0 ? safe : safe + url.slice(cut);
}

/**
 * Route-scoped body reader for /audit-periods (FEAT-BAT-01 D7). Registered in `applyBodyParsers`
 * before the global JSON parser, it consumes every body sent on the path, so that parser never sees
 * one. A malformed, duplicate-key, non-JSON, compressed or oversized body is drained and its problem
 * kept for `periodBody`, so the session, permission and shop checks answer first (401/403) and the
 * handler then answers the canonical 400/413. A body sent with a read is drained unparsed. Requests
 * without a body continue untouched; the create validator turns a missing body into a field error.
 */
export function registerPeriodBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(
    PERIOD_PATH,
    function periodBodyParser(req: PeriodRequest, _res: ServerResponse, next: () => void) {
      if (req.url) req.url = rewritePeriodPath(req.url);
      const length = contentLength(req.headers['content-length']);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && length === 0) return next();
      if (!chunked && length === null) return next();
      if (length !== null && !(length <= PERIOD_BODY_LIMIT))
        return defer(req, Number.isNaN(length) ? 'invalid_json' : 'too_large', next);
      if (req.method !== 'POST') return readBody(req, () => undefined, next);
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
        return defer(req, 'not_json', next);
      readBody(
        req,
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
