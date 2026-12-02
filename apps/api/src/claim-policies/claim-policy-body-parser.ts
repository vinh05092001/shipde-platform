import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The create route as Express matches it: case-insensitive, optional trailing slash. */
const CREATE_PATH = /^\/api\/v1\/policies\/claims\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** A 512-character source and seven evidence codes fit many times over. */
export const CLAIM_POLICY_BODY_LIMIT = 16 * 1024;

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

/** Strict reading: an empty body, another media type or invalid UTF-8 is not JSON. */
export function parseClaimPolicyBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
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

/**
 * Route-scoped JSON reader for `POST /api/v1/policies/claims` (FEAT-CLP-01 D7, following the
 * FEAT-ADR-01 address reader). Register it before the global JSON parser: it consumes the request,
 * so the global parser skips it and every other route keeps the global behaviour. A malformed,
 * non-JSON or oversized body gets the canonical envelope with `meta.correlation_id` and
 * `Cache-Control: private, no-store` instead of Express's default error page.
 */
export function registerClaimPolicyBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function claimPolicyJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !CREATE_PATH.test(pathname)) return next();
    if (Number(req.headers['content-length']) > CLAIM_POLICY_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= CLAIM_POLICY_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseClaimPolicyBody(req.headers['content-type'], Buffer.concat(chunks));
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
