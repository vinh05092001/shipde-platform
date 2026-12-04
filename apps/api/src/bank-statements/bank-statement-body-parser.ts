import type { IncomingMessage } from 'node:http';

/** The upload route as Express matches it: case-insensitive, optional trailing slash. */
const UPLOAD_PATH = /^\/api\/v1\/bank-statements\/imports\/?$/i;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const ENVELOPE_BYTES = 64 * 1024;

interface PendingBody {
  contentType: string | undefined;
  declaredLength: string | undefined;
  limit: number;
}
export type BankBodyRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  /** Set by the route reader; the body itself is read only after authorization (D2). */
  bankStatementBody?: PendingBody;
};
type BodyRequest = BankBodyRequest;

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

/** A body that cannot be used; the controller answers it as the canonical 400/413 (D4). */
export class BankBodyError extends Error {
  constructor(readonly code: 'INVALID_JSON' | 'TOO_LONG') {
    super(code);
  }
}

/**
 * D2: a session without its own shop gets 403 before the body is read, so the route reader only
 * sets the request aside: it records the content type, declared length and limit, removes the
 * length headers (body-parser 2 reads any request that declares a length or transfer coding, so
 * the global JSON parser would answer a malformed body itself) and leaves the stream unread. The
 * controller reads it with `readBankStatementBody` once the guards and the shop check passed.
 */
export function registerBankStatementBodyParser(
  app: { use: (...args: any[]) => unknown },
  maxFileBytes: number
): void {
  const limit = bankBodyLimit(maxFileBytes);
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function bankStatementJsonParser(req: BodyRequest, _res: unknown, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !UPLOAD_PATH.test(pathname)) return next();
    setBankBodyAside(req, limit);
    next();
  });
}

/**
 * Sets a request's body aside, unread, for `readBankStatementBody` after authorization (also used
 * by FEAT-BNK-03's allocation route): records the content type, declared length and limit and
 * removes the length headers so the global JSON parser skips the request.
 */
export function setBankBodyAside(req: BodyRequest, limit: number): void {
  req.bankStatementBody = {
    contentType: req.headers['content-type'],
    declaredLength: req.headers['content-length'],
    limit,
  };
  req.body = undefined;
  delete req.headers['content-length'];
  delete req.headers['transfer-encoding'];
}

/**
 * Reads the body set aside by the route reader, after authorization: at most the limit, strict
 * JSON (`parseBankStatementBody` unless the route passes its own strict `parse`). Rejects with
 * `BankBodyError`; a too large body is drained unread.
 */
export function readBankStatementBody(
  req: BodyRequest,
  parse: (contentType: string | undefined, raw: Buffer) => unknown = parseBankStatementBody
): Promise<unknown> {
  const pending = req.bankStatementBody;
  req.bankStatementBody = undefined;
  if (!pending) return Promise.reject(new BankBodyError('INVALID_JSON'));
  // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
  const declared = pending.declaredLength;
  if (declared !== undefined && /^[0-9]+$/.test(declared) && Number(declared) > pending.limit) {
    req.resume();
    return Promise.reject(new BankBodyError('TOO_LONG'));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (code: BankBodyError['code']) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      reject(new BankBodyError(code));
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= pending.limit) return void chunks.push(chunk);
      fail('TOO_LONG');
    });
    req.on('end', () => {
      if (done) return;
      try {
        const body = parse(pending.contentType, Buffer.concat(chunks));
        done = true;
        resolve(body);
      } catch {
        fail('INVALID_JSON');
      }
    });
    req.on('error', () => fail('INVALID_JSON'));
  });
}
