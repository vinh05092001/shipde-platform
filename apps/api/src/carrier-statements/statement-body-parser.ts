import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { strictJson } from './strict-json';

/** The upload route as Express matches it: case-insensitive, optional trailing slash. */
const UPLOAD_PATH = /^\/api\/v1\/carrier-statements\/imports\/?$/i;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const ENVELOPE_BYTES = 64 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/** JSON escaping can at most double CSV text that the file checks would accept. */
export function statementBodyLimit(maxFileBytes: number): number {
  return maxFileBytes * 2 + ENVELOPE_BYTES;
}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

// Kept for FEAT-CLM-04 claim-tracking-http, which reads its own bodies with this check.
/** True when the top-level object of valid JSON text names a key twice (JSON.parse keeps the last). */
export function hasDuplicateTopLevelKey(text: string): boolean {
  const keys = new Set<string>();
  let depth = 0;
  let expectKey = false;
  let topObject = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      // Unterminated string: not valid JSON (JSON.parse rejects it); never scan past the end.
      if (end >= text.length) return false;
      if (depth === 1 && expectKey) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (keys.has(key)) return true;
        keys.add(key);
        expectKey = false;
      }
      i = end;
    } else if (ch === '{' || ch === '[') {
      depth += 1;
      if (depth === 1) topObject = expectKey = ch === '{';
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
    } else if (ch === ',' && depth === 1 && topObject) {
      expectKey = true;
    }
  }
  return false;
}

/**
 * Strict reading: empty, non-JSON media type, invalid UTF-8, a duplicated key at any depth or a
 * number that is not a plain safe-integer literal is not accepted (the module's one strict reader).
 */
export function parseStatementBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  return strictJson(new TextDecoder('utf-8', { fatal: true }).decode(raw));
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const header = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  const tooLarge = status === 413;
  const body = JSON.stringify({
    error: {
      code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON' }],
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
 * Route-scoped JSON reader for `POST /api/v1/carrier-statements/imports` (FEAT-IMP-04 D7),
 * registered in `applyBodyParsers` before the global JSON parser, which it bypasses by consuming
 * the request. Malformed or oversized bodies get the canonical envelope before authentication.
 */
export function registerStatementBodyParser(
  app: { use: (...args: any[]) => unknown },
  maxFileBytes: number
): void {
  const limit = statementBodyLimit(maxFileBytes);
  app.use(function statementJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !UPLOAD_PATH.test(pathname)) return next();
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (declared !== undefined && /^[0-9]+$/.test(declared) && Number(declared) > limit) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= limit) return void chunks.push(chunk);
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
