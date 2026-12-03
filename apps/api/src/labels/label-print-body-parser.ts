import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/** The print route as Express matches it: case-insensitive, optional trailing slash. */
const PRINT_PATH = /^\/api\/v1\/shipments\/labels\/print\/?$/i;
/** 50 UUIDs and a paper size fit in about 2 KiB; 8 KiB leaves room for whitespace. */
export const PRINT_BODY_LIMIT = 8 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const header = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  const tooLarge = status === 413;
  // The submitted text is never echoed: the parser's own message can quote it.
  const body = JSON.stringify({
    error: {
      code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON' }],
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
 * Route-scoped JSON reader for `POST /api/v1/shipments/labels/print` (FEAT-LBL-02 D2), registered
 * in `applyBodyParsers` before the global JSON parser, which it bypasses by consuming the request.
 * An empty, non-JSON, compressed, malformed, duplicate-key or oversized body gets the canonical 400
 * or 413 envelope.
 */
export function registerLabelPrintBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function labelPrintJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !PRINT_PATH.test(pathname)) return next();
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (
      declared !== undefined &&
      /^[0-9]+$/.test(declared) &&
      Number(declared) > PRINT_BODY_LIMIT
    ) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= PRINT_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      try {
        if (encoding !== 'identity') throw new Error('encoded');
        req.body = parseStatementBody(req.headers['content-type'], Buffer.concat(chunks));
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
