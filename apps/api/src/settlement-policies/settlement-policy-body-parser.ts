import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** Every settlement policy route as Express matches it: case-insensitive, optional trailing slash. */
const POLICY_PATH =
  /^\/api\/v1\/policies\/settlement(?:\/[^/]*(?:\/(?:submit|approve|reject))?)?\/?$/i;
/** The create route takes a JSON body. */
const CREATE_PATH = /^\/api\/v1\/policies\/settlement\/?$/i;
/** The A2 review routes take an optional JSON body (D12). */
const REVIEW_PATH = /^\/api\/v1\/policies\/settlement\/[^/]+\/(?:submit|approve|reject)\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** 60 holidays and a 512-code-point source fully \u-escaped fit several times over. */
export const POLICY_BODY_LIMIT = 32 * 1024;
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

/**
 * Exactly `application/json` (no `+json` or `-seq`), with at most one `charset=utf-8` parameter.
 * Parts are split on `;` and trimmed of HTTP optional whitespace (space, tab) only.
 */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

function hasBody(req: BodyRequest) {
  return (
    req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length']) > 0
  );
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
 * Route-scoped body reader for /policies/settlement (FEAT-SET-01 D8). Registered in
 * applyBodyParsers before the global JSON parser, it marks the body as read so no global parser
 * answers these routes with a bare error. Malformed JSON or invalid UTF-8 is 400, a body over 32 KiB
 * is 413, and another media type, charset or content encoding is 415, all in the canonical envelope.
 * Read routes take no body; a review route takes none or a JSON one. Any JSON value is accepted;
 * the controller rejects a non-object after authentication.
 */
export function registerSettlementPolicyBodyParser(app: { use: (...args: any[]) => unknown }) {
  app.use(function settlementPolicyBodyParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!POLICY_PATH.test(pathname)) return next();
    req._body = true;
    const isCreate = req.method === 'POST' && CREATE_PATH.test(pathname);
    const isReview = req.method === 'POST' && REVIEW_PATH.test(pathname);
    // A review call without a body reaches the guards with `req.body` undefined (D12).
    if (isReview && !hasBody(req)) return next();
    if (!isCreate && !isReview) {
      if (!hasBody(req)) return next();
      req.resume();
      return reject(req, res, 'unexpected');
    }
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type'])) {
      req.resume();
      return reject(req, res, 'media_type');
    }
    if (Number(req.headers['content-length']) > POLICY_BODY_LIMIT) {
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
      if (size > POLICY_BODY_LIMIT) return fail('too_large');
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        req.body = JSON.parse(UTF8.decode(Buffer.concat(chunks)));
      } catch {
        return fail('invalid_json');
      }
      done = true;
      next();
    });
    req.on('error', () => fail('invalid_json'));
  });
}
