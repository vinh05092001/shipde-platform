import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The upload route as Express matches it: case-insensitive, optional trailing slash. */
const UPLOAD_PATH = /^\/api\/v1\/bank-statements\/imports\/?$/i;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const ENVELOPE_BYTES = 64 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/** Base64 of the largest accepted file plus the JSON envelope. */
export function bankBodyLimit(maxFileBytes: number): number {
  return Math.ceil(maxFileBytes / 3) * 4 + ENVELOPE_BYTES;
}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  // Only HTTP optional whitespace (space, tab) is trimmed.
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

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
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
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

/** Strict reading: empty, non-JSON media type, invalid UTF-8 or a duplicated key is refused. */
export function parseBankStatementBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  const body: unknown = JSON.parse(text);
  if (hasDuplicateTopLevelKey(text)) throw new Error('duplicate key');
  return body;
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const header = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  const tooLarge = status === 413;
  // The submitted text is never echoed: the parser's own message can quote it.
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
 * Route-scoped JSON reader for `POST /api/v1/bank-statements/imports` (FEAT-IMP-05 D4), registered
 * in `applyBodyParsers` before the global JSON parser, which it bypasses by consuming the request.
 * Malformed or oversized bodies get the canonical envelope before authentication.
 */
export function registerBankStatementBodyParser(
  app: { use: (...args: any[]) => unknown },
  maxFileBytes: number
): void {
  const limit = bankBodyLimit(maxFileBytes);
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function bankStatementJsonParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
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
        req.body = parseBankStatementBody(req.headers['content-type'], Buffer.concat(chunks));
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
