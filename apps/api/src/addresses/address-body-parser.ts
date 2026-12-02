import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The preview route as Express matches it: case-insensitive, optional trailing slash. */
const PREVIEW_PATH = /^\/api\/v1\/addresses\/normalize\/preview\/?$/i;
/** Only the declared `application/json`, optionally with `charset=utf-8` (no `+json` or `-seq`). */
const JSON_MEDIA_TYPE = /^application\/json\s*(?:;\s*charset\s*=\s*"?utf-8"?\s*)?$/i;
/** Three 128-character fields fit many times over; anything larger is not an address. */
export const ADDRESS_BODY_LIMIT = 16 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown };

/** Strict reading: an empty body, another media type or invalid UTF-8 is not JSON. */
export function parseAddressBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length || !JSON_MEDIA_TYPE.test((contentType ?? '').trim())) throw new Error('not JSON');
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
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function addressPreviewJsonParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.method !== 'POST' || !PREVIEW_PATH.test((req.url ?? '').split('?')[0])) return next();
    if (Number(req.headers['content-length']) > ADDRESS_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= ADDRESS_BODY_LIMIT) return void chunks.push(chunk);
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
