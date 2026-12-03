import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { hasDuplicateTopLevelKey } from '../carrier-statements/statement-body-parser';

/**
 * The submit route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, claim id, `/submit` plus the rest of the target.
 */
const SUBMIT_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/claims\/)([^/?#]+)(\/submit\/?(?:[?#].*)?)$/is;
/** The pathname Express routes on. */
const SUBMIT_PATH = /^\/api\/v1\/claims\/[^/]+\/submit\/?$/i;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** `{"confirm":true}` fits many times over. */
export const CLAIM_SUBMIT_BODY_LIMIT = 1024;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D7: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its
 * own 400 quoting the value. Such a segment becomes a fixed unknown id, so the guards answer
 * 401/403 first and the service then gives the canonical 404. The raw value is never kept.
 */
export function rewriteSubmitPath(url: string): string {
  const m = SUBMIT_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/**
 * D7: an empty body without a conflicting media type becomes `{}`, so unauthenticated calls still
 * meet 401/403 and the missing confirmation is a 400 after them. Otherwise strict JSON: UTF-8,
 * `application/json`, no duplicated key (JSON.parse would keep the last `confirm`).
 */
export function parseSubmitBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length) {
    if (contentType !== undefined && !isJsonMediaType(contentType)) throw new Error('not JSON');
    return {};
  }
  if (!isJsonMediaType(contentType)) throw new Error('not JSON');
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
      fields: [
        {
          field: 'body',
          code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON',
          message: 'Kiểm tra nội dung yêu cầu',
        },
      ],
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

function readBody(req: BodyRequest, res: ServerResponse, next: () => void): void {
  // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
  const declared = req.headers['content-length'];
  if (
    declared !== undefined &&
    /^[0-9]+$/.test(declared) &&
    Number(declared) > CLAIM_SUBMIT_BODY_LIMIT
  ) {
    req.resume();
    return reject(req, res, 413);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size <= CLAIM_SUBMIT_BODY_LIMIT) return void chunks.push(chunk);
    done = true;
    chunks.length = 0;
    reject(req, res, 413);
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    try {
      req.body = parseSubmitBody(req.headers['content-type'], Buffer.concat(chunks));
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
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser: the path guard first, then the
 * route-scoped reader for `POST /api/v1/claims/{id}/submit`, which consumes the request so the
 * global parser skips it. Malformed or oversized bodies get the canonical envelope.
 */
export function registerClaimSubmitHttp(app: { use: (...args: any[]) => unknown }): void {
  app.use(function claimSubmitPathGuard(req: BodyRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteSubmitPath(req.url);
    next();
  });
  app.use(function claimSubmitJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !SUBMIT_PATH.test(pathname)) return next();
    readBody(req, res, next);
  });
}
