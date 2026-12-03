import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { isJsonMediaType } from '../addresses/address-body-parser';

/** The profile route as Express matches it: case-insensitive, optional trailing slash. */
const PROFILE_PATH = /^\/api\/v1\/carrier-accounts\/[^/]+\/permission-profile\/?$/i;
/** `{"permission_profile":"OBSERVE"}` fits many times over. */
export const PROFILE_BODY_LIMIT = 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type BodyRequest = IncomingMessage & { body?: unknown; path?: string; _body?: boolean };

/** Strict reading: an empty body, another media type, an encoding or invalid UTF-8 is not JSON. */
export function parseProfileBody(headers: IncomingMessage['headers'], raw: Buffer): unknown {
  const encoding = String(headers['content-encoding'] ?? 'identity').toLowerCase();
  if (encoding !== 'identity' || !raw.length || !isJsonMediaType(headers['content-type'])) {
    throw new Error('not JSON');
  }
  return JSON.parse(UTF8.decode(raw));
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
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/**
 * Route-scoped JSON reader for PUT /carrier-accounts/{id}/permission-profile (FEAT-CAR-03), so a
 * malformed or oversized body keeps the canonical envelope instead of the global parser's bare
 * error. Register it before the global JSON parser; it marks the body read so that parser skips.
 */
export function registerCarrierProfileBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function carrierProfileJsonParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'PUT' || !PROFILE_PATH.test(pathname)) return next();
    req._body = true;
    if (Number(req.headers['content-length']) > PROFILE_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (status: 400 | 413) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      req.resume();
      reject(req, res, status);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > PROFILE_BODY_LIMIT) return fail(413);
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        req.body = parseProfileBody(req.headers, Buffer.concat(chunks));
      } catch {
        return fail(400);
      }
      done = true;
      next();
    });
    req.on('error', () => fail(400));
  });
}
