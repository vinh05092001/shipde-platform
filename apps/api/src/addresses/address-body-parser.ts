import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The preview route as Express matches it: case-insensitive, optional trailing slash. */
const PREVIEW_PATH = /^\/api\/v1\/addresses\/normalize\/preview\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** Three 128-character fields fit many times over; anything larger is not an address. */
export const ADDRESS_BODY_LIMIT = 16 * 1024;

/** Express's request: `path` is the pathname it routes on, also for an absolute-form target. */
type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/**
 * Exactly `application/json` (no `+json` or `-seq`), with at most one `charset=utf-8` parameter.
 * Parameters are split on `;` with optional surrounding whitespace; an empty or other parameter,
 * or a half-quoted value, is not the declared JSON.
 */
export function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  // Only HTTP optional whitespace (space, tab) around parts; String.trim() would also strip NBSP and others.
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/** Strict reading: an empty body, another media type or invalid UTF-8 is not JSON. */
export function parseAddressBody(contentType: string | undefined, raw: Buffer): unknown {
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
 * Route-scoped JSON reader for the address preview (FEAT-ADR-01). Register it before the global
 * JSON parser: it consumes the request, so the global parser skips it, and every other route keeps
 * the global behaviour. Only `POST` on the exact preview path is read, and an unreadable body is
 * rejected before authentication. Any JSON value is accepted here (including `null`); the
 * controller's validation turns a non-object into a canonical field error after authentication.
 */
export function registerAddressBodyParser(app: { use: (...args: any[]) => unknown }): void {
  registerRouteJsonReader(app, PREVIEW_PATH, ADDRESS_BODY_LIMIT);
}

/**
 * The same strict reader for another exact route (also used by FEAT-CAR-02 connect, FEAT-SUP-01
 * replies and, with `PATCH`, its status route). Only the given method is read; `POST` when none is
 * given.
 */
export function registerRouteJsonReader(
  app: { use: (...args: any[]) => unknown },
  path: RegExp,
  limit: number,
  method: 'POST' | 'PATCH' | 'PUT' = 'POST'
): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function routeScopedJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== method || !path.test(pathname)) return next();
    if (Number(req.headers['content-length']) > limit) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= limit) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseAddressBody(req.headers['content-type'], Buffer.concat(chunks));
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
