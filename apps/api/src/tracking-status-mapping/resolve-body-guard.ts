import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The resolve route as Express matches it: case-insensitive, optional trailing slash. */
const RESOLVE_PATH = /^\/api\/v1\/tracking\/status-mappings\/resolve\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/**
 * Whether the request declares a body. Content-Length is a decimal count, so `0` and `00` are both
 * empty; any other value (including a malformed one) is treated as a body. Transfer-Encoding is
 * left to bodyIsEmpty, which reads the stream, since a chunked body may carry zero bytes.
 */
export function declaresBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * Waits for a coded (chunked) body without buffering it: the first byte decides "not empty" at once,
 * the end of the stream with no byte decides "empty". The stream is consumed either way, so the
 * request is marked read for the body parsers that follow.
 */
function bodyIsEmpty(req: IncomingMessage, done: (empty: boolean) => void): void {
  let settled = false;
  const settle = (empty: boolean) => {
    if (settled) return;
    settled = true;
    req.off('data', onData);
    done(empty);
  };
  const onData = (chunk: Buffer) => {
    if (chunk.length > 0) settle(false);
  };
  req.on('data', onData);
  req.once('end', () => {
    (req as IncomingMessage & { _body?: boolean })._body = true;
    settle(true);
  });
  req.once('error', () => settle(false));
}

/**
 * The resolve route takes no body (D7). Registered before the global JSON parser, so a body on it
 * (malformed, oversized or otherwise) never reaches that parser's non-canonical error and is
 * rejected unread with the canonical 400 envelope, before authentication. Other routes pass.
 */
export function registerStatusResolveBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function trackingStatusResolveBodyGuard(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!RESOLVE_PATH.test(pathname)) return next();
    if (declaresBody(req.headers)) return reject(req, res);
    if (req.headers['transfer-encoding'] === undefined) return next();
    // Chunked (or other coded) framing: only the bytes decide. An empty chunked body passes.
    bodyIsEmpty(req, (empty) => (empty ? next() : reject(req, res)));
  });
}

/** Canonical 400 for a body on the resolve route; the rest of the body is discarded unread. */
function reject(req: IncomingMessage, res: ServerResponse): void {
  req.resume();
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const body = JSON.stringify({
    error: {
      code: 'VALIDATION_ERROR',
      message: 'Yêu cầu tra cứu không nhận nội dung',
      retryable: false,
      fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Không gửi nội dung yêu cầu' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(400, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}
