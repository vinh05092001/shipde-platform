import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/** The action route as Express matches it: case-insensitive, optional trailing slash. */
const ACTION_PATH = /^\/api\/v1\/recipient-tracking\/[^/]+\/actions\/?$/i;
/** 200 characters fit even when every one is a JSON surrogate-pair escape (12 bytes). */
export const RECIPIENT_ACTION_BODY_LIMIT = 4 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string; _body?: boolean };

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const tooLarge = status === 413;
  // The submitted text is never echoed: the parser's own message can quote it.
  const body = JSON.stringify({
    error: {
      code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [
        {
          field: 'body',
          code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON',
          message: tooLarge ? 'Nội dung quá lớn' : 'Body phải là JSON hợp lệ',
        },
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
 * Route-scoped strict JSON reader for `POST /api/v1/recipient-tracking/{token}/actions`
 * (FEAT-RECIP-02 D7), registered with the FEAT-RECIP-01 guards before the global JSON parser. An
 * empty, non-JSON, invalid UTF-8, duplicate-key or oversized body gets the canonical envelope.
 */
export function registerRecipientActionParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function strictActionJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !ACTION_PATH.test(pathname)) return next();
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (
      declared !== undefined &&
      /^[0-9]+$/.test(declared) &&
      Number(declared) > RECIPIENT_ACTION_BODY_LIMIT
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
      if (size <= RECIPIENT_ACTION_BODY_LIMIT) return void chunks.push(chunk);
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
      req._body = true;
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
