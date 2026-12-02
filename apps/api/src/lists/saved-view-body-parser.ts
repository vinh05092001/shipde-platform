import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
// Same strict reading as the claim policy create route: application/json, UTF-8, non-empty.
import { parseClaimPolicyBody as parseStrictJson } from '../claim-policies/claim-policy-body-parser';

/** The create route as Express matches it: case-insensitive, optional trailing slash. */
const CREATE_PATH = /^\/api\/v1\/lists\/[^/]+\/views\/?$/i;
/** An 80-character name, a few query parameters and the column list fit many times over. */
export const SAVED_VIEW_BODY_LIMIT = 16 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  // The submitted text is never echoed: the parser's own message can quote it.
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [
        status === 413
          ? { field: 'body', code: 'TOO_LONG', message: 'Nội dung quá lớn' }
          : { field: 'body', code: 'INVALID_JSON', message: 'Nội dung phải là JSON hợp lệ' },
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
 * Route-scoped JSON reader for `POST /api/v1/lists/:listKey/views` (FEAT-COM-02 D15, following the
 * FEAT-CLP-01 reader). Registered before the global JSON parser, it consumes the request, so a
 * malformed, non-JSON or oversized body gets the canonical envelope instead of Express's error page.
 */
export function registerSavedViewBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function savedViewJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !CREATE_PATH.test(pathname)) return next();
    if (Number(req.headers['content-length']) > SAVED_VIEW_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= SAVED_VIEW_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseStrictJson(req.headers['content-type'], Buffer.concat(chunks));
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
