import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The live-quote, comparison (FEAT-SEL-01) and routing-decision (FEAT-SEL-03) routes as Express
 * matches them: case-insensitive, optional trailing slash.
 */
const QUOTE_PATH = /^\/api\/v1\/shipping-options\/(?:live-quotes|comparison|routing-decision)\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** 25 account IDs and 20 service codes fit many times over. */
export const QUOTE_BODY_LIMIT = 16 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** Express's request plus the receipt time the quote budget counts from (D3). */
export type QuoteRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  _body?: boolean;
  quoteReceivedAt?: number;
};

/** Exactly `application/json`, with at most one `charset=utf-8` parameter. */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

function reject(req: QuoteRequest, res: ServerResponse, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const code = status === 413 ? 'TOO_LONG' : 'INVALID_JSON';
  // The submitted text is never echoed: a parser message can quote it.
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code, message: 'Gửi một đối tượng JSON không nén' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/**
 * Route-scoped JSON reader for POST /shipping-options/live-quotes (FEAT-QTE-01 D8) and
 * /shipping-options/comparison (FEAT-SEL-01) and /routing-decision (FEAT-SEL-03). Register it
 * before the global JSON parser: a malformed, empty, non-JSON or compressed body is a canonical 400
 * (so the global parser's 415 is unreachable here) and an oversized one a canonical 413, both with
 * `meta.correlation_id`. It also stamps the receipt time the 8 s budget counts from (D3), before
 * any guard runs. Every other route keeps the global behaviour.
 */
export function registerQuoteBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function liveQuoteJsonParser(req: QuoteRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !QUOTE_PATH.test(pathname)) return next();
    req.quoteReceivedAt ??= Date.now();
    // Marks the body as read so the global JSON and urlencoded parsers skip this request.
    req._body = true;
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type'])) {
      req.resume();
      return reject(req, res, 400);
    }
    if (Number(req.headers['content-length']) > QUOTE_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= QUOTE_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        if (!size) throw new Error('empty');
        req.body = JSON.parse(UTF8.decode(Buffer.concat(chunks)));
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
