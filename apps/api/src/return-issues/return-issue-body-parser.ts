import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/** The open route as Express matches it: case-insensitive, optional trailing slash. */
const OPEN_PATH = /^(\/api\/v1\/returns\/)([^/?#]+)(\/issue-cases\/?)$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404 (D7). */
const UNKNOWN = 'invalid';
/** `{"issue_type":"MISSING_ITEM"}` with generous whitespace fits many times over. */
export const ISSUE_BODY_LIMIT = 4 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const header = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  const tooLarge = status === 413;
  const body = JSON.stringify({
    error: {
      code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [
        tooLarge
          ? { field: 'body', code: 'TOO_LONG', message: 'Nội dung quá lớn.' }
          : { field: 'body', code: 'INVALID_JSON', message: 'Nội dung phải là JSON hợp lệ.' },
      ],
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
 * Route-scoped reader for `POST /api/v1/returns/{return_id}/issue-cases` (FEAT-RET-06 D7),
 * registered in `applyBodyParsers` before the global JSON parser. An undecodable id (`%FF`)
 * becomes a fixed unknown id, so the guards answer first and then the canonical 404; empty,
 * malformed, non-JSON, duplicate-key or oversized bodies get the canonical envelope.
 */
export function registerReturnIssueBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function returnIssueParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const [pathname, ...query] = (req.url ?? '').split('?');
    const match = OPEN_PATH.exec(pathname);
    if (req.method !== 'POST' || !match) return next();
    if (!decodable(match[2]))
      req.url = `${match[1]}${UNKNOWN}${match[3]}${query.length ? `?${query.join('?')}` : ''}`;
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (
      declared !== undefined &&
      /^[0-9]+$/.test(declared) &&
      Number(declared) > ISSUE_BODY_LIMIT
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
      if (size <= ISSUE_BODY_LIMIT) return void chunks.push(chunk);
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
      if (!done) {
        done = true;
        reject(req, res, 400);
      }
    });
  });
}
