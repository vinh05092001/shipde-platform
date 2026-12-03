import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseBankStatementBody } from '../bank-statements/bank-statement-body-parser';

/** The allocation route as Express matches it: case-insensitive, optional trailing slash. */
const ALLOCATE_PATH = /^\/api\/v1\/bank-allocations\/?$/i;
/** Four short fields: anything larger is not an allocation (D9). */
export const ALLOCATION_BODY_LIMIT = 4 * 1024;
/** A JSON number written as a plain integer: no fraction, exponent or leading zero. */
const INTEGER_LITERAL = /^-?(?:0|[1-9][0-9]*)$/;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/**
 * JSON.parse rounds `1.5e0`, `100.0` and 17-digit literals to numbers that look valid. A number not
 * written as a plain integer becomes NaN, so the input check refuses it instead of reading a
 * rounded amount. The source text needs a runtime with JSON.parse source access (Node 21+); without
 * it every number is refused (fail closed).
 */
function exactNumbers(_key: string, value: unknown, context?: { source?: unknown }): unknown {
  if (typeof value !== 'number') return value;
  const source = context?.source;
  return typeof source === 'string' && INTEGER_LITERAL.test(source) ? value : Number.NaN;
}

/**
 * Strict reading: the bank statement reader's checks (JSON media type, valid UTF-8, JSON text, no
 * duplicated top-level key), then the value with every number checked against its literal.
 */
export function parseAllocationBody(contentType: string | undefined, raw: Buffer): unknown {
  parseBankStatementBody(contentType, raw);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  return JSON.parse(text, exactNumbers as (key: string, value: unknown) => unknown);
}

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
 * Route-scoped JSON reader for `POST /api/v1/bank-allocations` (FEAT-BNK-03 D9), registered in
 * `applyBodyParsers` before the global JSON parser, which it bypasses by consuming the request.
 * Malformed or oversized bodies get the canonical envelope before authentication.
 */
export function registerAllocationBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function bankAllocationJsonParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !ALLOCATE_PATH.test(pathname)) return next();
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (
      declared !== undefined &&
      /^[0-9]+$/.test(declared) &&
      Number(declared) > ALLOCATION_BODY_LIMIT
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
      if (size <= ALLOCATION_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseAllocationBody(req.headers['content-type'], Buffer.concat(chunks));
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
