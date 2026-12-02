import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

export const DRAFT_PATH = '/api/v1/drafts';
/** The largest support_request draft fully \u-escaped is about 32 KiB. */
const DRAFT_BODY_LIMIT = 64 * 1024;

type Next = (err?: unknown) => void;
type DraftRequest = IncomingMessage & { body?: unknown };

function reject(req: DraftRequest, res: Response, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const message = status === 413 ? 'Bản nháp quá lớn' : 'Nội dung JSON không hợp lệ';
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  res.status(status).json({
    error: {
      code: 'VALIDATION_ERROR',
      message,
      retryable: false,
      fields: [{ field: 'body', code: 'INVALID', message }],
    },
    meta: { correlation_id: correlationId },
  });
}

/**
 * JSON reader for draft routes. Nest's strict global parser answers a `null` or malformed body
 * with a bare 400; this one parses any JSON value so the controller can reject it as
 * VALIDATION_ERROR on `body`, and answers unparsable input in the canonical envelope (AC-05).
 * Register it before the global JSON parser.
 */
export function registerDraftBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(DRAFT_PATH, function draftJsonParser(req: DraftRequest, res: Response, next: Next) {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return next();
    if (Number(req.headers['content-length']) > DRAFT_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > DRAFT_BODY_LIMIT) {
        done = true;
        chunks.length = 0;
        return reject(req, res, 413);
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      } catch {
        return reject(req, res, 400);
      }
      // The stream is consumed, so the global parser sees it finished and skips it.
      next();
    });
    req.on('error', (err) => {
      if (!done) {
        done = true;
        next(err);
      }
    });
  });
}
