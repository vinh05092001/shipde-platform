import type { IncomingMessage, ServerResponse } from 'node:http';
import { isJsonMediaType } from '../shipment-drafts/shipment-draft-body-parser';
import { sendError } from '../shipment-drafts/shipment-draft-http';
import { contractFieldOf } from './rate-version-input';
import type { PathSegment } from './rate-version-input';

export const RATE_VERSIONS_PATH = '/api/v1/rates/versions';
/** Five zones of fifty brackets each fit in well under 32 KiB of JSON. */
export const RATE_VERSION_BODY_LIMIT = 32 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const DECIMAL = /^[0-9]+$/;
const INTEGER_TOKEN = /^-?(?:0|[1-9][0-9]*)$/;
/**
 * One version id segment as Express routes it: optional origin, any case, optional review action
 * (FEAT-RATE-03) or `/simulation` or `/examples` sub-resource (FEAT-RATE-05), optional slash.
 * The literal `effective` segment (FEAT-RATE-04) also matches, but always decodes, so it is never
 * rewritten.
 */
const ID_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/rates\/versions\/)([^/?#]+)((?:\/(?:submit|approve|reject|simulation|examples))?\/?(?:[?#].*)?)$/is;

type BodyRequest = IncomingMessage & { body?: unknown };
type Problem = 'too_large' | 'invalid_json' | 'not_json';

/**
 * JSON.parse rounds number literals (15000.0000000000001 becomes 15000) and reads 1e3 as 1000, so
 * every number is checked on its source token (Node >= 21 reviver context): only a plain integer
 * literal survives, anything else becomes NaN and fails the integer check by field name (D4).
 */
function integerTokens(_key: string, value: unknown, context?: { source?: string }) {
  if (typeof value !== 'number') return value;
  return context?.source !== undefined && INTEGER_TOKEN.test(context.source) ? value : Number.NaN;
}

const JSON_SPACE = new Set([' ', '\t', '\n', '\r']);

/**
 * A repeated key (D4, AC-RATE-02-02). `field` is the contract field path the validator would use,
 * or `body` when the path is not a contract field, so a client key name is never echoed.
 */
export class DuplicateKeyError extends Error {
  constructor(readonly field: string) {
    super('duplicate key');
  }
}

type Frame = { keys: Set<string>; key: string | null } | { index: number };

/** The structured location of the current key: object keys and array indexes stay distinct. */
function pathOf(stack: Frame[]): PathSegment[] | null {
  const path: PathSegment[] = [];
  for (const frame of stack) {
    if ('index' in frame) path.push({ index: frame.index });
    else if (frame.key === null) return null;
    else path.push({ key: frame.key });
  }
  return path;
}

/**
 * JSON.parse keeps only the last of a repeated key, so a hidden first value would never be
 * validated. Scans text JSON.parse already accepted, tracking the object key and array index of
 * every enclosing container as separate segments, and returns the contract field of the first
 * repeated key (decoded comparison), or `body` when its location is not a contract field.
 */
export function duplicateKeyPath(text: string): string | null {
  const stack: Frame[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const top = stack[stack.length - 1];
    if (char === '{') stack.push({ keys: new Set(), key: null });
    else if (char === '[') stack.push({ index: 0 });
    else if (char === '}' || char === ']') stack.pop();
    else if (char === ',' && top && 'index' in top) top.index += 1;
    else if (char === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      let next = end + 1;
      while (JSON_SPACE.has(text[next])) next += 1;
      if (top && 'keys' in top && text[next] === ':') {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        top.key = key;
        if (top.keys.has(key)) {
          const path = pathOf(stack);
          return (path && contractFieldOf(path)) ?? 'body';
        }
        top.keys.add(key);
      }
      i = end;
    }
  }
  return null;
}

/** Strict reading: UTF-8 JSON, no repeated key at any level (JSON.parse would keep the last). */
export function parseRateVersionBody(raw: Buffer): unknown {
  const text = UTF8.decode(raw);
  const body: unknown = JSON.parse(text, integerTokens);
  const repeated = duplicateKeyPath(text);
  if (repeated !== null) throw new DuplicateKeyError(repeated);
  return body;
}

/** The code follows the detected error; the field only says where it is shown (D4). */
export function bodyRejection(err: unknown): { field: string; code: string } {
  if (err instanceof DuplicateKeyError) return { field: err.field, code: 'DUPLICATE_KEY' };
  return { field: 'body', code: 'INVALID_JSON' };
}

function reject(
  req: BodyRequest,
  res: ServerResponse,
  problem: Problem,
  field = 'body',
  code: string = problem.toUpperCase()
) {
  req.resume();
  // The submitted text is never echoed: the parser's own message can quote it.
  sendError(req, res, problem === 'too_large' ? 413 : 400, {
    code: problem === 'too_large' ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message: 'Nội dung yêu cầu không hợp lệ',
    retryable: false,
    fields: [{ field, code, message: 'Kiểm tra nội dung gửi lên' }],
  });
}

/** The pathname Express routes on, also for an absolute-form target (`POST http://host/...`). */
function postPathname(req: BodyRequest & { originalUrl?: string }): string | null {
  if (req.method !== 'POST') return null;
  const target = req.originalUrl ?? req.url ?? '';
  return URL.canParse(target) ? new URL(target).pathname : target.split(/[?#]/)[0];
}

export function isCreateTarget(req: BodyRequest & { originalUrl?: string }): boolean {
  return /^\/api\/v1\/rates\/versions\/?$/i.test(postPathname(req) ?? '');
}

/**
 * FEAT-RATE-03 D6: submit, approve and reject bodies are read with the same strict reader, and so
 * is a FEAT-RATE-05 A2 test example (D10); none of them has a nested contract field path.
 */
export function isReviewTarget(req: BodyRequest & { originalUrl?: string }): boolean {
  return /^\/api\/v1\/rates\/versions\/[^/]+\/(?:submit|approve|reject|examples)\/?$/i.test(
    postPathname(req) ?? ''
  );
}

/**
 * Express decodes `:id` before Nest runs, so an undecodable segment (`%FF`) would become Express's
 * own 400. Such a segment is replaced by a fixed non-UUID value, so the request still passes the
 * session and permission guards and then gets the canonical 404 (D9). The raw value is dropped.
 */
export function rewriteRateVersionPath(url: string): string {
  const m = ID_TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}invalid${m[3]}`;
  }
}

/**
 * Route-scoped reader for /rates/versions (D7), registered before the global JSON parser. It
 * consumes every body sent on the path: the create and review-action bodies are parsed strictly,
 * any other body is drained unread. A malformed, non-JSON, compressed or oversized body gets the canonical envelope.
 */
export function registerRateVersionBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function rateVersionPathGuard(req: BodyRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteRateVersionPath(req.url);
    next();
  });
  app.use(
    RATE_VERSIONS_PATH,
    function rateVersionBodyParser(req: BodyRequest, res: ServerResponse, next: () => void) {
      const header = req.headers['content-length'];
      // Decimal only: Number() would also read "0x10" or " 1e3".
      const length = typeof header === 'string' && DECIMAL.test(header) ? Number(header) : 0;
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && !(length > 0)) return next();
      if (length > RATE_VERSION_BODY_LIMIT) return reject(req, res, 'too_large');
      const create = isCreateTarget(req);
      const review = !create && isReviewTarget(req);
      const parsed = create || review;
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      const notJson =
        parsed && (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']));
      // A chunked body may still turn out empty (only the last chunk): that is checked per byte.
      if (notJson && !chunked) return reject(req, res, 'not_json');
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const fail = (problem: Problem, field?: string, code?: string) => {
        if (done) return;
        done = true;
        chunks.length = 0;
        reject(req, res, problem, field, code);
      };
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > RATE_VERSION_BODY_LIMIT) return fail('too_large');
        if (notJson && size > 0) return fail('not_json');
        if (parsed) chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        // D6: zero received bytes is no body, whatever the framing headers said (an empty chunked
        // body is only the terminating chunk); the route's own validator decides if one is needed.
        if (parsed && size > 0) {
          try {
            req.body = parseRateVersionBody(Buffer.concat(chunks));
          } catch (err) {
            const { field, code } = bodyRejection(err);
            // A review body has no nested contract field: a repeated key is shown on `body`.
            return fail('invalid_json', review ? 'body' : field, code);
          }
        }
        done = true;
        next();
      });
      req.on('error', () => fail('invalid_json'));
    }
  );
}
