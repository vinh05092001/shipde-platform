import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/** The cancel route as Express matches it: case-insensitive, optional trailing slash. */
const CANCEL_PATH = /^\/api\/v1\/shipments\/[^/]+\/cancel\/?$/i;
/** A cancel body is two short fields; 4 KiB is many times that. */
export const CANCEL_BODY_LIMIT = 4 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`, ...). */
function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  req.resume();
  const header = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  const tooLarge = status === 413;
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  // The submitted text is never echoed.
  res.end(
    JSON.stringify({
      error: {
        code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
        message: 'Nội dung yêu cầu không hợp lệ',
        retryable: false,
        fields: [
          {
            field: 'body',
            code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON',
            message: tooLarge ? 'Nội dung quá lớn' : 'Cần JSON UTF-8 hợp lệ, không trùng khóa',
          },
        ],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/**
 * Route-scoped JSON reader for `POST /api/v1/shipments/{id}/cancel` (FEAT-SHP-06 D9), registered in
 * `applyBodyParsers` before the global JSON parser, which it bypasses by consuming the request.
 * Malformed JSON, a duplicated key, a non-JSON media type and an oversized body get the canonical
 * envelope. A request without a body continues untouched: the controller answers it after the session
 * and permission checks.
 */
export function registerShipmentCancelBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function shipmentCancelParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !CANCEL_PATH.test(pathname) || !hasBody(req.headers))
      return next();
    const declared = req.headers['content-length'];
    if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > CANCEL_BODY_LIMIT)
      return reject(req, res, 413);
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity') return reject(req, res, 400);
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= CANCEL_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseStatementBody(req.headers['content-type'], Buffer.concat(chunks));
      } catch {
        return reject(req, res, 400);
      }
      next();
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(req, res, 400);
    });
  });
}
