import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/** The selection and read routes as Express matches them: prefix, the id, the rest of the target. */
const SELECT_TARGET = /^(\/api\/v1\/orders\/)([^/?#]+)(\/quote-snapshots\/?(?:[?#].*)?)$/is;
const READ_TARGET = /^(\/api\/v1\/quote-snapshots\/)([^/?#]+)(\/?(?:[?#].*)?)$/is;
const SELECT_PATH = /^\/api\/v1\/orders\/[^/]+\/quote-snapshots\/?$/i;
/** A selection body is a route, a parcel and two ids; 8 KiB is many times that. */
export const SELECTION_BODY_LIMIT = 8 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string; _body?: boolean };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D17: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would be its own
 * 400 quoting the value. Such a segment becomes the fixed `invalid`, which is no UUID, so the guards
 * answer first and then the service its 404. The raw value is never kept.
 */
export function rewriteSelectionPath(url: string): string {
  for (const target of [SELECT_TARGET, READ_TARGET]) {
    const m = target.exec(url);
    if (m) return decodable(m[2]) ? url : `${m[1]}invalid${m[3]}`;
  }
  return url;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero. */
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
        fields: [{ field: 'body', code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON' }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/**
 * Route-scoped path guard and JSON reader for FEAT-QTE-03 A2 (D17), registered in
 * `applyBodyParsers` before the global JSON parser. A request without a body continues untouched
 * and the controller answers it after the session and permission checks.
 */
export function registerQuoteSelectionHttp(app: { use: (...args: any[]) => unknown }): void {
  app.use(function quoteSelectionReader(req: BodyRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteSelectionPath(req.url);
    const pathname = (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !SELECT_PATH.test(pathname) || !hasBody(req.headers))
      return next();
    req._body = true;
    const declared = req.headers['content-length'];
    if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > SELECTION_BODY_LIMIT)
      return reject(req, res, 413);
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity') return reject(req, res, 400);
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= SELECTION_BODY_LIMIT) return void chunks.push(chunk);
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
