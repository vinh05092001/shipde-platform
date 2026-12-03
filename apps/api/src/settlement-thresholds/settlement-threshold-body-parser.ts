import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { hasDuplicateKey } from '../carrier-address-mapping/mapping-snapshot';

/** The threshold route as Express matches it: case-insensitive, optional trailing slash. */
const THRESHOLD_PATH = /^\/api\/v1\/policies\/settlement-thresholds\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** A plain JSON integer literal: no fraction, no exponent. */
const INTEGER_LITERAL = /^-?(?:0|[1-9]\d*)$/;
/** A 512-code-point source fully \u-escaped fits with room to spare. */
export const THRESHOLD_BODY_LIMIT = 8 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type BodyRequest = IncomingMessage & { body?: unknown; _body?: boolean; path?: string };
type Problem = 'invalid_json' | 'too_large' | 'media_type' | 'unexpected';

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
 * Strict JSON (D8): invalid UTF-8, a repeated key (JSON.parse would keep only the last value) or
 * invalid JSON throws. A number literal that is not a plain integer becomes NaN, so `1.0` or `1e6`
 * fails the integer field check instead of passing as a rounded value.
 */
export function parseThresholdBody(raw: Buffer): unknown {
  const text = UTF8.decode(raw);
  const value: unknown = JSON.parse(text, (_key, v: unknown, ctx?: { source?: string }) =>
    typeof v === 'number' && !(ctx?.source !== undefined && INTEGER_LITERAL.test(ctx.source))
      ? Number.NaN
      : v
  );
  if (hasDuplicateKey(text)) throw new Error('duplicate key');
  return value;
}

/** Canonical envelope with meta.correlation_id; the submitted text is never echoed. */
function reject(req: BodyRequest, res: ServerResponse, problem: Problem) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const body = JSON.stringify({
    error: {
      code: CODES[problem],
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [
        { field: 'body', code: problem.toUpperCase(), message: 'Kiểm tra nội dung gửi lên' },
      ],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(STATUS[problem], {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/**
 * Route-scoped body reader for /policies/settlement-thresholds (FEAT-SET-02 D8), registered in
 * applyBodyParsers before the global JSON parser. Malformed JSON, invalid UTF-8 or a repeated key is
 * 400, a body over 8 KiB is 413, another media type, charset or content encoding is 415, and a body
 * on the list route is 400, each in the canonical envelope.
 */
export function registerSettlementThresholdBodyParser(app: { use: (...args: any[]) => unknown }) {
  app.use(function settlementThresholdBodyParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!THRESHOLD_PATH.test(pathname)) return next();
    req._body = true;
    const length = contentLength(req);
    if (req.method !== 'POST') {
      if (req.headers['transfer-encoding'] === undefined && !length) return next();
      req.resume();
      return reject(req, res, 'unexpected');
    }
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type'])) {
      req.resume();
      return reject(req, res, 'media_type');
    }
    if (length !== null && length > THRESHOLD_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 'too_large');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (problem: Problem) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      req.resume();
      reject(req, res, problem);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > THRESHOLD_BODY_LIMIT) return fail('too_large');
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        req.body = parseThresholdBody(Buffer.concat(chunks));
      } catch {
        return fail('invalid_json');
      }
      done = true;
      next();
    });
    req.on('error', () => fail('invalid_json'));
  });
}
