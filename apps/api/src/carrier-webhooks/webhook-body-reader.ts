import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The receiver route as Express matches it: case-insensitive, optional trailing slash. */
export const WEBHOOK_PATH =
  /^\/api\/v1\/carrier-webhooks\/(?:(?:ghtk|ghn|viettel-post)\/)?([^/]+)\/?$/i;
/** Carrier status callbacks are a few KiB; anything larger is not one (D4). */
export const WEBHOOK_BODY_LIMIT = 64 * 1024;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;

type Problem = 'too_large' | 'empty' | 'not_json' | 'encoding' | 'path';
type WebhookRequest = IncomingMessage & {
  body?: unknown;
  _body?: boolean;
  path?: string;
  originalUrl?: string;
};
const GHTK_PATH = /^\/api\/v1\/carrier-webhooks\/ghtk\//i;
const ghtkHashes = new WeakMap<IncomingMessage, string>();

/** The hash must not accompany the request into controllers, access logs or exception metadata. */
function captureGhtkHash(req: WebhookRequest, pathname: string): void {
  const target = req.originalUrl ?? req.url ?? '';
  const query = target.indexOf('?');
  if (query < 0) return;
  const values = new URLSearchParams(target.slice(query + 1)).getAll('hash');
  if (values.length === 1) ghtkHashes.set(req, values[0]);
  req.url = pathname;
  if (req.originalUrl !== undefined) req.originalUrl = pathname;
}

export function takeGhtkHash(req: IncomingMessage): string | undefined {
  const value = ghtkHashes.get(req);
  ghtkHashes.delete(req);
  return value;
}

const PROBLEMS: Record<Problem, { status: 400 | 413; code: string; field: string }> = {
  too_large: { status: 413, code: 'TOO_LONG', field: 'body' },
  empty: { status: 400, code: 'REQUIRED', field: 'body' },
  not_json: { status: 400, code: 'INVALID_MEDIA_TYPE', field: 'content-type' },
  encoding: { status: 400, code: 'UNSUPPORTED_ENCODING', field: 'content-encoding' },
  path: { status: 400, code: 'INVALID_FORMAT', field: 'accountId' },
};

/** Only the allowed media names, with at most one UTF-8 charset. */
export function webhookMediaType(contentType: string | undefined): 'json' | 'form' | null {
  if (typeof contentType !== 'string') return null;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (params.length > 1 || !params.every((param) => UTF8_CHARSET.test(param))) return null;
  if (type.toLowerCase() === 'application/json') return 'json';
  if (type.toLowerCase() === 'application/x-www-form-urlencoded') return 'form';
  return null;
}

export function isJsonMediaType(contentType: string | undefined): boolean {
  return webhookMediaType(contentType) === 'json';
}

/** Express decodes the path parameter before any filter runs and answers a URIError itself. */
function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

function reject(req: WebhookRequest, res: ServerResponse, problem: Problem) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const { status, code, field } = PROBLEMS[problem];
  // The submitted bytes are never echoed.
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung webhook không hợp lệ',
      retryable: false,
      fields: [{ field, code }],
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
 * Route-scoped raw reader for carrier webhooks (FEAT-TRK-01 D4). The signature covers the exact
 * wire bytes, so the body is kept as a Buffer and never re-serialized; a compressed body is
 * rejected rather than decoded. Register before the global JSON parser: it marks the body read so
 * the global parsers skip it, and every other route keeps the global behaviour.
 */
export function registerWebhookBodyReader(app: { use: (...args: any[]) => unknown }): void {
  app.use(function carrierWebhookRawReader(
    req: WebhookRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    const match = req.method === 'POST' ? WEBHOOK_PATH.exec(pathname) : null;
    const ghtk = GHTK_PATH.test(pathname);
    if (ghtk) captureGhtkHash(req, pathname);
    if (!match) return next();
    req._body = true;
    const early = (problem: Problem) => {
      req.resume();
      reject(req, res, problem);
    };
    if (!decodable(match[1])) return early('path');
    // D4: any Content-Encoding, `identity` included, is refused rather than interpreted.
    if (req.headers['content-encoding'] !== undefined) return early('encoding');
    const media = webhookMediaType(req.headers['content-type']);
    if (media !== 'json' && !(ghtk && media === 'form')) return early('not_json');
    if (Number(req.headers['content-length']) > WEBHOOK_BODY_LIMIT) return early('too_large');
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= WEBHOOK_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 'too_large');
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!size) return reject(req, res, 'empty');
      req.body = Buffer.concat(chunks);
      next();
    });
    // An aborted or broken upload is the sender's input, never a bare framework error.
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(req, res, 'empty');
    });
  });
}
