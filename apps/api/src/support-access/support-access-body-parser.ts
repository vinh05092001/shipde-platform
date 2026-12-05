import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { readFlatJson } from './support-access.input';

/** Both routes as Express matches them: case-insensitive, optional trailing slash. */
const FAMILY = /^\/api\/v1\/support\/access-grants(?:\/revoke-active)?\/?$/i;
const CREATE = /^\/api\/v1\/support\/access-grants\/?$/i;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** Two short fields fit many times over. */
export const SUPPORT_ACCESS_BODY_LIMIT = 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/**
 * The create route takes one strict JSON object; the revoke route takes no body at all.
 * Returns the parsed body, or throws when the bytes are not acceptable for that route.
 */
export function parseSupportAccessBody(
  isCreate: boolean,
  contentType: string | undefined,
  raw: Buffer
): unknown {
  if (!isCreate) {
    if (raw.length) throw new Error('body not allowed');
    return {};
  }
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  return readFlatJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw));
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const header = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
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
 * Route-scoped body reader for /api/v1/support/access-grants (FEAT-SEC-02 D7), registered in
 * applyBodyParsers before the global JSON parser. It consumes the request, so a malformed,
 * duplicate-key, oversized or unexpected body gets the canonical envelope instead of Express's.
 */
export function registerSupportAccessBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function supportAccessBodyReader(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !FAMILY.test(pathname)) return next();
    const isCreate = CREATE.test(pathname);
    // Content-Length is a decimal count ("00" is an empty body); Node rejects malformed values.
    const declared = req.headers['content-length'];
    if (declared !== undefined && Number.parseInt(declared, 10) > SUPPORT_ACCESS_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= SUPPORT_ACCESS_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseSupportAccessBody(
          isCreate,
          req.headers['content-type'],
          Buffer.concat(chunks)
        );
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
