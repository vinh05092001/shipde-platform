import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

export const ADDRESS_PREVIEW_PATHS = ['/api/v1/addresses/normalize/preview'];
/** Three 128-character fields fit many times over; anything larger is not an address. */
export const ADDRESS_BODY_LIMIT = 16 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown };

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
 * the global behaviour. Any JSON value is accepted here (including `null`); the controller's
 * validation turns a non-object into a canonical field error after authentication.
 */
export function registerAddressBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(
    ADDRESS_PREVIEW_PATHS,
    function addressPreviewJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
      if (req.method !== 'POST') return next();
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
        if (!size) return next();
        const isJson = /^application\/json\b/i.test(String(req.headers['content-type'] ?? ''));
        try {
          if (!isJson) throw new Error('not JSON');
          req.body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
    }
  );
}
