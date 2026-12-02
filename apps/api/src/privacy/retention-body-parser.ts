import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The PUT route as Express matches it: case-insensitive, optional trailing slash. */
const SET_PATH = /^\/api\/v1\/privacy\/retention-policies\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** Two short fields fit many times over. */
export const RETENTION_BODY_LIMIT = 1024;

/** Express's request; `retentionRaw` keeps the decoded text for the strict literal checks. */
export type RetentionBodyRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  retentionRaw?: string;
};

/** Exactly `application/json`, with at most one `charset=utf-8` parameter. */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  // Only HTTP optional whitespace (space, tab); String.trim() would also strip NBSP and others.
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/** Strict reading: an empty body, another media type or invalid UTF-8 is not JSON. */
export function parseRetentionBody(contentType: string | undefined, raw: Buffer) {
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  return { text, body: JSON.parse(text) as unknown };
}

function reject(req: RetentionBodyRequest, res: ServerResponse, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  // The submitted text is never echoed: the parser's own message can quote it.
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: status === 413 ? 'TOO_LONG' : 'INVALID_JSON' }],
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
 * Route-scoped JSON reader for `PUT /api/v1/privacy/retention-policies` (FEAT-SEC-01 D7, the
 * FEAT-CLP-01 reader pattern). Register it before the global JSON parser: it consumes the request,
 * so the global parser skips it. A malformed, non-JSON or oversized body gets the canonical
 * envelope with `meta.correlation_id` instead of Express's default error page.
 */
export function registerRetentionBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function retentionJsonParser(
    req: RetentionBodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'PUT' || !SET_PATH.test(pathname)) return next();
    // Decimal only: a leading zero ("00") is still a length, never an octal or hex number.
    const declared = req.headers['content-length'];
    if (declared && /^[0-9]+$/.test(declared) && Number(declared) > RETENTION_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= RETENTION_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const { text, body } = parseRetentionBody(
          req.headers['content-type'],
          Buffer.concat(chunks)
        );
        req.body = body;
        req.retentionRaw = text;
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
