import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The weights route and the FEAT-SEL-03 A2 routing policy route as Express matches them:
 * case-insensitive, optional trailing slash. Both bodies are small integers, booleans and codes.
 */
const SAVE_PATH = /^\/api\/v1\/shipping-options\/(?:recommendation-weights|routing-policy)\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** Four small integers fit many times over. */
export const WEIGHTS_BODY_LIMIT = 4 * 1024;

/** Express's request: `path` is the pathname it routes on, also for an absolute-form target. */
type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/** Exactly `application/json`, with at most one `charset=utf-8` parameter. */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  // Only HTTP optional whitespace (space, tab); String.trim() would also strip NBSP and others.
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/** A plain integer literal: no fraction or exponent that JSON.parse could round to an integer. */
const INTEGER_LITERAL = /^-?\d+$/;

/**
 * Every field of the save body is a whole number, so a number written any other way (`99.9…9`,
 * `25.0`, `1e0`) becomes NaN and fails validation by field name, even where JSON.parse would round
 * it to an integer (AC-SEL-02-02). The reviver sees the decoded key and the raw source text.
 */
function integerLiteralsOnly(_key: string, value: unknown, context?: { source?: string }) {
  if (typeof value !== 'number') return value;
  return INTEGER_LITERAL.test(context?.source ?? '') ? value : Number.NaN;
}

/** Strict reading: an empty body, another media type or invalid UTF-8 is not JSON. */
export function parseWeightsBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  return JSON.parse(text, integerLiteralsOnly as (key: string, value: unknown) => unknown);
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  // The submitted text is never echoed: the parser's own message can quote it.
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: status === 413 ? 'TOO_LONG' : 'INVALID_JSON' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/** A request that announces a body: a positive length or a chunked transfer. */
function hasBody(req: IncomingMessage): boolean {
  const length = Number(req.headers['content-length'] ?? 0);
  return req.headers['transfer-encoding'] !== undefined || length !== 0;
}

/**
 * Route-scoped JSON reader for `/api/v1/shipping-options/recommendation-weights` (FEAT-SEL-02 D7,
 * following the FEAT-CLP-01 claim policy reader). Register it before the global JSON parser: it
 * consumes the request, so the global parser skips it and every other route keeps the global
 * behaviour. A malformed, non-JSON or oversized save body, and any body sent with a read, gets the
 * canonical envelope with `meta.correlation_id` and `Cache-Control: private, no-store` instead of
 * Express's default error page.
 */
export function registerWeightsBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function recommendationWeightsJsonParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!SAVE_PATH.test(pathname)) return next();
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!hasBody(req)) return next();
      req.resume();
      return reject(req, res, 400);
    }
    if (req.method !== 'POST') return next();
    if (Number(req.headers['content-length']) > WEIGHTS_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= WEIGHTS_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseWeightsBody(req.headers['content-type'], Buffer.concat(chunks));
      } catch {
        return reject(req, res, 400);
      }
      next();
    });
    req.on('error', () => {
      if (!done) {
        done = true;
        reject(req, res, 400);
      }
    });
  });
}
