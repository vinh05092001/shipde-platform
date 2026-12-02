import type { IncomingMessage } from 'node:http';
import type { Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

export const DRAFT_PATH = '/api/v1/drafts';
/** The largest support_request draft fully \u-escaped is about 32 KiB. */
const DRAFT_BODY_LIMIT = 64 * 1024;
const DECODERS: Record<string, (() => Transform) | undefined> = {
  identity: undefined,
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

type Next = (err?: unknown) => void;
type DraftRequest = IncomingMessage & { body?: unknown; _body?: boolean };
type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'encoding';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Bản nháp quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Bản nháp phải gửi dưới dạng JSON',
  encoding: 'Kiểu nén nội dung không được hỗ trợ',
};

function reject(req: DraftRequest, res: Response, problem: Problem) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const message = MESSAGES[problem];
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  res.status(problem === 'too_large' ? 413 : 400).json({
    error: {
      code: 'VALIDATION_ERROR',
      message,
      retryable: false,
      fields: [{ field: 'body', code: 'INVALID', message }],
    },
    meta: { correlation_id: correlationId },
  });
}

function hasBody(req: DraftRequest) {
  return (
    req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length']) > 0
  );
}

/**
 * Body reader for draft routes, whatever the content type or encoding. Nest's global parsers answer
 * a `null`, malformed, oversized or form-encoded body with a bare error; this one decodes gzip,
 * deflate or br like them, parses any JSON value so the controller can reject it as
 * VALIDATION_ERROR on `body`, and answers everything else in the canonical envelope (AC-05, D6).
 * The 64 KiB limit applies to the decoded body. Register it before the global parsers.
 */
export function registerDraftBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(DRAFT_PATH, function draftBodyParser(req: DraftRequest, res: Response, next: Next) {
    if (!hasBody(req)) return next();
    // Marks the body as read so the global JSON and urlencoded parsers skip this request.
    req._body = true;
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (!Object.hasOwn(DECODERS, encoding)) {
      req.resume();
      return reject(req, res, 'encoding');
    }
    if (Number(req.headers['content-length']) > DRAFT_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 'too_large');
    }
    const decoder = DECODERS[encoding];
    const source: Readable = decoder ? req.pipe(decoder()) : req;
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (problem: Problem) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      if (source !== req) {
        req.unpipe();
        source.destroy();
      }
      req.resume();
      reject(req, res, problem);
    };
    source.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > DRAFT_BODY_LIMIT) return fail('too_large');
      chunks.push(chunk);
    });
    source.on('end', () => {
      if (done) return;
      if (!size) {
        done = true;
        return next();
      }
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
        return fail('not_json');
      }
      try {
        req.body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return fail('invalid_json');
      }
      done = true;
      next();
    });
    // A corrupt compressed body is the client's input, not a server failure.
    if (source !== req) source.on('error', () => fail('invalid_json'));
    req.on('error', (err) => {
      if (done) return;
      done = true;
      next(err);
    });
  });
}
