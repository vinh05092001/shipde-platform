import type { IncomingMessage } from 'node:http';
import type { Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

export const DRAFT_PATH = '/api/v1/drafts';
/** The largest support_request draft fully \u-escaped is about 32 KiB. */
const DRAFT_BODY_LIMIT = 64 * 1024;
/** Compressed bytes read before decoding: stored (level 0) deflate adds well under 1 %. */
const COMPRESSED_BODY_LIMIT = 2 * DRAFT_BODY_LIMIT;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** Methods whose draft route reads a body; read and discard take neither body nor encoding. */
const BODY_METHODS = new Set(['PUT', 'POST', 'PATCH']);
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const DECODERS: Record<string, (() => Transform) | undefined> = {
  identity: undefined,
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

type Next = (err?: unknown) => void;
type DraftRequest = IncomingMessage & { body?: unknown; _body?: boolean };
type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'encoding' | 'empty' | 'unexpected';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Bản nháp quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Bản nháp phải gửi dưới dạng JSON',
  encoding: 'Kiểu nén nội dung không được hỗ trợ',
  empty: 'Bản nháp không được để trống',
  unexpected: 'Yêu cầu này không nhận nội dung',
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

/**
 * Exactly `application/json` (no `+json` or `-seq`), with at most one `charset=utf-8` parameter.
 * Parts are split on `;` and trimmed of HTTP optional whitespace (space, tab) only.
 */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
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
 * The 64 KiB limit applies to the decoded body; an empty body on a save, or any body or encoding on
 * a read or discard, is 400 here too, never a bare Nest error. Register it before the global parsers.
 */
export function registerDraftBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(DRAFT_PATH, function draftBodyParser(req: DraftRequest, res: Response, next: Next) {
    // Marks the body as read so the global JSON and urlencoded parsers skip this request.
    req._body = true;
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (!Object.hasOwn(DECODERS, encoding)) {
      req.resume();
      return reject(req, res, 'encoding');
    }
    const readsBody = BODY_METHODS.has(String(req.method).toUpperCase());
    // Read and discard take no body: anything that would reach a later parser is rejected here.
    if (!readsBody && (hasBody(req) || encoding !== 'identity')) {
      req.resume();
      return reject(req, res, 'unexpected');
    }
    if (!hasBody(req)) return readsBody ? reject(req, res, 'empty') : next();
    const decoder = DECODERS[encoding];
    // Content-Length counts wire bytes; the decoded limit is enforced while reading.
    const rawLimit = decoder ? COMPRESSED_BODY_LIMIT : DRAFT_BODY_LIMIT;
    if (Number(req.headers['content-length']) > rawLimit) {
      req.resume();
      return reject(req, res, 'too_large');
    }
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
    let rawSize = 0;
    if (decoder) {
      req.on('data', (chunk: Buffer) => {
        rawSize += chunk.length;
        if (rawSize > COMPRESSED_BODY_LIMIT) fail('too_large');
      });
    }
    source.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > DRAFT_BODY_LIMIT) return fail('too_large');
      chunks.push(chunk);
    });
    source.on('end', () => {
      if (done) return;
      if (!size) return fail('empty');
      if (!isJsonMediaType(req.headers['content-type'])) return fail('not_json');
      try {
        // Fatal decoding: an invalid UTF-8 byte is a 400, never a silent U+FFFD in saved text.
        req.body = JSON.parse(UTF8.decode(Buffer.concat(chunks)));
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
