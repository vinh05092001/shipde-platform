import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { OPENING_CARRY_FIELDS } from './settlement-opening-carry.service';
import { THRESHOLD_FIELDS } from './settlement-threshold-input';

/** Every threshold route as Express matches it: case-insensitive, optional trailing slash. */
const THRESHOLD_PATH =
  /^\/api\/v1\/policies\/settlement-thresholds(?:\/effective|\/opening-carry(?:\/[^/]+)?|\/(?:opening-carry\/)?[^/]+\/approve)?\/?$/i;
/** The create route, the only one whose body is required (D13: approve takes none or `{}`). */
const CREATE_PATH = /^\/api\/v1\/policies\/settlement-thresholds(?:\/opening-carry)?\/?$/i;
const APPROVE_PATH =
  /^\/api\/v1\/policies\/settlement-thresholds\/(?:opening-carry\/)?[^/]+\/approve\/?$/i;
const OPENING_CARRY_PATH = /\/opening-carry\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** A plain JSON integer literal: no fraction, no exponent. */
const INTEGER_LITERAL = /^-?(?:0|[1-9]\d*)$/;
/** A 512-code-point source fully \u-escaped fits with room to spare. */
export const THRESHOLD_BODY_LIMIT = 8 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const JSON_SPACE = new Set([' ', '\t', '\n', '\r']);

/** Where a problem the reader found waits until the guards have run (D5, D8). */
export const BODY_PROBLEM = Symbol('settlementThresholdBodyProblem');

type Problem = 'invalid_json' | 'too_large' | 'media_type' | 'unexpected';
export interface BodyProblem {
  problem: Problem;
  /** The repeated top-level contract field, or `body`. */
  field: string;
  code: string;
}
export type BodyRequest = IncomingMessage & {
  body?: unknown;
  _body?: boolean;
  path?: string;
  [BODY_PROBLEM]?: BodyProblem;
};

const STATUS: Record<Problem, 400 | 413 | 415> = {
  invalid_json: 400,
  unexpected: 400,
  too_large: 413,
  media_type: 415,
};
const CODES: Record<Problem, string> = {
  invalid_json: 'VALIDATION_ERROR',
  unexpected: 'VALIDATION_ERROR',
  too_large: 'PAYLOAD_TOO_LARGE',
  media_type: 'UNSUPPORTED_MEDIA_TYPE',
};

/** A strict-JSON failure; `field` names a repeated top-level contract field, else `body`. */
export class ThresholdBodyError extends Error {
  constructor(
    readonly field: string,
    readonly code: 'INVALID_JSON' | 'DUPLICATE_KEY'
  ) {
    super(code);
  }
}

/** Exactly `application/json`, with at most one `charset=utf-8` parameter. */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/** Content-Length read as a decimal number (`00` is empty); absent or malformed is null. */
function contentLength(req: BodyRequest): number | null {
  const raw = req.headers['content-length'];
  return typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : null;
}

/**
 * The first key repeated inside one object of already valid JSON, with its depth (1 = top level),
 * or null. Keys are compared after JSON unescaping, so `"a"` and `"a"` are the same key.
 */
function repeatedKey(text: string): { key: string; depth: number } | null {
  const objects: (Set<string> | null)[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '{') objects.push(new Set());
    else if (char === '[') objects.push(null);
    else if (char === '}' || char === ']') objects.pop();
    else if (char === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      let next = end + 1;
      while (JSON_SPACE.has(text[next])) next += 1;
      const keys = objects[objects.length - 1];
      if (keys && text[next] === ':') {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (keys.has(key)) return { key, depth: objects.length };
        keys.add(key);
      }
      i = end;
    }
  }
  return null;
}

/**
 * Strict JSON (D8): invalid UTF-8, a repeated key (JSON.parse would keep only the last value) or
 * invalid JSON throws. A number literal that is not a plain integer becomes NaN, so `1.0` or `1e6`
 * fails the integer field check instead of passing as a rounded value. A repeated contract field
 * is named so the caller knows what to correct (AC-SET-02-02); any other repeated key is `body`.
 */
export function parseThresholdBody(raw: Buffer, fields = THRESHOLD_FIELDS): unknown {
  let text: string;
  let value: unknown;
  try {
    text = UTF8.decode(raw);
    value = JSON.parse(text, (_key, v: unknown, ctx?: { source?: string }) =>
      typeof v === 'number' && !(ctx?.source !== undefined && INTEGER_LITERAL.test(ctx.source))
        ? Number.NaN
        : v
    );
  } catch {
    throw new ThresholdBodyError('body', 'INVALID_JSON');
  }
  const repeated = repeatedKey(text);
  if (repeated) {
    const named = repeated.depth === 1 && fields.has(repeated.key);
    throw new ThresholdBodyError(named ? repeated.key : 'body', 'DUPLICATE_KEY');
  }
  return value;
}

/**
 * The answer for a problem the reader recorded. The controller throws it only after the session
 * and permission guards and the shopless-session check, so those always answer first (D5).
 */
export function throwBodyProblem(req: BodyRequest): void {
  const found = req[BODY_PROBLEM];
  if (!found) return;
  throw new CanonicalApiException(
    STATUS[found.problem],
    CODES[found.problem],
    'Nội dung yêu cầu không hợp lệ',
    false,
    undefined,
    [{ field: found.field, code: found.code, message: 'Kiểm tra nội dung gửi lên' }]
  );
}

/**
 * Route-scoped body reader for /policies/settlement-thresholds and its approve and effective routes
 * (FEAT-SET-02 D8, D13), registered in applyBodyParsers before the global JSON parser. It never
 * answers by itself: malformed JSON, invalid UTF-8 or a repeated key (400), a body over 8 KiB (413),
 * another media type, charset or content encoding (415) and a body on a read route (400) are
 * recorded on the request and thrown by the controller after the guards, so a missing session is
 * 401 and a session without a shop is 403 whatever the body holds (D5). An approve without a body
 * passes through unread.
 */
export function registerSettlementThresholdBodyParser(app: { use: (...args: any[]) => unknown }) {
  app.use(function settlementThresholdBodyParser(
    req: BodyRequest,
    _res: ServerResponse,
    next: () => void
  ) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!THRESHOLD_PATH.test(pathname)) return next();
    req._body = true;
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    // Records the problem, drops what was read and drains the rest without keeping it.
    const defer = (problem: Problem, field = 'body', code = problem.toUpperCase()) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      req[BODY_PROBLEM] = { problem, field, code };
      req.resume();
      next();
    };
    const length = contentLength(req);
    const hasBody = req.headers['transfer-encoding'] !== undefined || Boolean(length);
    const create = CREATE_PATH.test(pathname);
    if (req.method !== 'POST' || !(create || APPROVE_PATH.test(pathname))) {
      return hasBody ? defer('unexpected') : next();
    }
    if (!create && !hasBody) return next();
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type'])) {
      return defer('media_type');
    }
    if (length !== null && length > THRESHOLD_BODY_LIMIT) return defer('too_large');
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > THRESHOLD_BODY_LIMIT) return defer('too_large');
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        req.body = parseThresholdBody(
          Buffer.concat(chunks),
          OPENING_CARRY_PATH.test(pathname) ? OPENING_CARRY_FIELDS : THRESHOLD_FIELDS
        );
      } catch (err) {
        const bad = err instanceof ThresholdBodyError ? err : null;
        return defer('invalid_json', bad?.field, bad?.code);
      }
      done = true;
      next();
    });
    req.on('error', () => defer('invalid_json'));
  });
}
