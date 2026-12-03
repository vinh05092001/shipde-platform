import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { sendError } from './shipment-draft-http';

export const SHIPMENT_DRAFT_PATH = '/api/v1/shipment-drafts';
/** A draft body is a handful of numbers and a 500-character note; 16 KiB is many times that. */
export const SHIPMENT_DRAFT_BODY_LIMIT = 16 * 1024;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type DraftRequest = IncomingMessage & {
  body?: unknown;
  originalUrl?: string;
  shipmentDraftBodyProblem?: Problem;
};
type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'duplicate_key' | 'non_integer_number';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
  duplicate_key: 'Một trường xuất hiện nhiều lần',
  non_integer_number: 'Mọi số phải là số nguyên, không có phần thập phân hoặc số mũ',
};
/** The draft target as Express matches it; groups: prefix, draft id, rest of the target. */
const DRAFT_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipment-drafts\/)([^/?#]+)((?:\/[^?#]*)?(?:[?#].*)?)$/is;
const NUMBER = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
/** The discard route as Express matches it (absolute form, any case, optional trailing slash). */
const DISCARD_TARGET =
  /^(?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipment-drafts\/[^/?#]+\/discard\/?(?:[?#].*)?$/is;

/**
 * FEAT-SHP-02 D8: an undecodable draft id (`%FF`) would become Express's own 400 quoting the
 * value. Replace it with a fixed non-UUID, so the guards run first and the service answers 404.
 */
export function rewriteDraftPath(url: string): string {
  const m = DRAFT_TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}invalid${m[3]}`;
  }
}

/**
 * Checks text that JSON.parse accepted for what it would hide: a repeated object key (the last
 * one silently wins) and a number literal with a fraction or exponent (`1.0000000000000001`
 * rounds to 1, `1e3` is 1000). A literal that stays fractional reaches field validation.
 */
export function jsonProblem(text: string): Problem | null {
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const keys = stack[stack.length - 1];
      if (expectKey && keys) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (keys.has(key)) return 'duplicate_key';
        keys.add(key);
        expectKey = false;
      }
      i = j;
    } else if (c === '{' || c === '[') {
      stack.push(c === '{' ? new Set() : null);
      expectKey = c === '{';
    } else if (c === '}' || c === ']') stack.pop();
    else if (c === ',') expectKey = Boolean(stack[stack.length - 1]);
    else if (c === '-' || (c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i;
      const literal = NUMBER.exec(text)?.[0] ?? c;
      // Only a fraction or exponent that parses to an integer is hidden; `1.5` stays a field error.
      if (/[.eE]/.test(literal) && Number.isInteger(Number(literal))) return 'non_integer_number';
      i += literal.length - 1;
    }
  }
  return null;
}

/** Exactly `application/json`, optionally with one `charset=utf-8` parameter. */
export function isJsonMediaType(contentType: unknown): boolean {
  if (typeof contentType !== 'string') return false;
  const [type, ...params] = contentType.split(';').map((p) => p.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/**
 * D12(a): discard decides permission before the body, so a body problem there is not answered here.
 * It is recorded on the request, the body is dropped and its length headers removed (so the global
 * JSON parser sees no body), and the request goes on to the guards once the stream is drained; the
 * controller raises the recorded problem after them via `recordedBodyProblem`.
 */
function defer(req: DraftRequest, next: () => void, problem: Problem, drained: boolean) {
  req.shipmentDraftBodyProblem = problem;
  req.body = undefined;
  delete req.headers['content-length'];
  delete req.headers['transfer-encoding'];
  if (drained) return next();
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    next();
  };
  req.on('end', go);
  req.on('error', go);
  req.resume();
}

/** The body problem the reader recorded for a discard, as the canonical 400/413, or null. */
export function recordedBodyProblem(req: unknown): CanonicalApiException | null {
  const problem = (req as DraftRequest | null)?.shipmentDraftBodyProblem;
  if (!problem || !(problem in MESSAGES)) return null;
  const message = MESSAGES[problem];
  const tooLarge = problem === 'too_large';
  return new CanonicalApiException(
    tooLarge ? 413 : 400,
    tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message,
    false,
    undefined,
    [{ field: 'body', code: problem.toUpperCase(), message }]
  );
}

function reject(req: DraftRequest, res: ServerResponse, problem: Problem) {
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

/**
 * A body sent with a read is ignored (D8), but body-parser 2 skips a request only once its stream
 * has ended: a GET left unread would still be parsed by the global JSON parser. Drain it unread,
 * bounded like any draft body, then continue.
 */
function discard(req: DraftRequest, res: ServerResponse, next: () => void) {
  let size = 0;
  let done = false;
  const finish = (problem?: Problem) => {
    if (done) return;
    done = true;
    if (problem) reject(req, res, problem);
    else next();
  };
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > SHIPMENT_DRAFT_BODY_LIMIT) finish('too_large');
  });
  req.on('end', () => finish());
  req.on('error', () => finish('invalid_json'));
}

/**
 * Route-scoped body reader for /shipment-drafts (D8). Registered before the global JSON parser, it
 * consumes every body sent on the path, so that parser (which skips a finished stream) never sees
 * one, and answers a malformed, non-JSON, compressed or oversized body in the canonical envelope
 * instead of Nest's bare error. Requests without a body continue untouched; the controller turns a
 * missing body into a field error.
 */
export function registerShipmentDraftBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function shipmentDraftPathGuard(req: DraftRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteDraftPath(req.url);
    next();
  });
  app.use(
    SHIPMENT_DRAFT_PATH,
    function shipmentDraftBodyParser(req: DraftRequest, res: ServerResponse, next: () => void) {
      const length = Number(req.headers['content-length'] ?? 0);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && !(length > 0)) return next();
      const deferred =
        req.method === 'POST' && DISCARD_TARGET.test(req.originalUrl ?? req.url ?? '');
      if (length > SHIPMENT_DRAFT_BODY_LIMIT)
        return deferred ? defer(req, next, 'too_large', false) : reject(req, res, 'too_large');
      // Only create, update and discard read a body; a body sent with a read is drained, never parsed.
      if (req.method !== 'POST' && req.method !== 'PATCH') return discard(req, res, next);
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
        return deferred ? defer(req, next, 'not_json', false) : reject(req, res, 'not_json');
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const fail = (problem: Problem, drained = true) => {
        if (done) return;
        done = true;
        chunks.length = 0;
        if (deferred) defer(req, next, problem, drained);
        else reject(req, res, problem);
      };
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > SHIPMENT_DRAFT_BODY_LIMIT) return fail('too_large', false);
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        let text: string;
        try {
          text = UTF8.decode(Buffer.concat(chunks));
          req.body = JSON.parse(text);
        } catch {
          return fail('invalid_json');
        }
        const problem = jsonProblem(text);
        if (problem) return fail(problem);
        done = true;
        next();
      });
      req.on('error', () => fail('invalid_json'));
    }
  );
}
