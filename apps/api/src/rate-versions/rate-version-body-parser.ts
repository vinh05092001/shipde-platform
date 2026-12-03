import type { IncomingMessage, ServerResponse } from 'node:http';
import { hasDuplicateKey } from '../carrier-address-mapping/mapping-snapshot';
import { isJsonMediaType } from '../shipment-drafts/shipment-draft-body-parser';
import { sendError } from '../shipment-drafts/shipment-draft-http';

export const RATE_VERSIONS_PATH = '/api/v1/rates/versions';
/** Five zones of fifty brackets each fit in well under 32 KiB of JSON. */
export const RATE_VERSION_BODY_LIMIT = 32 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const DECIMAL = /^[0-9]+$/;
const INTEGER_TOKEN = /^-?(?:0|[1-9][0-9]*)$/;
/** One version id segment as Express routes it: optional origin, any case, optional slash. */
const ID_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/rates\/versions\/)([^/?#]+)(\/?(?:[?#].*)?)$/is;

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

/** Strict reading: UTF-8 JSON, no repeated key at any level (JSON.parse would keep the last). */
export function parseRateVersionBody(raw: Buffer): unknown {
  const text = UTF8.decode(raw);
  const body: unknown = JSON.parse(text, integerTokens);
  if (hasDuplicateKey(text)) throw new Error('duplicate key');
  return body;
}

function reject(req: BodyRequest, res: ServerResponse, problem: Problem) {
  req.resume();
  // The submitted text is never echoed: the parser's own message can quote it.
  sendError(req, res, problem === 'too_large' ? 413 : 400, {
    code: problem === 'too_large' ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message: 'Nội dung yêu cầu không hợp lệ',
    retryable: false,
    fields: [{ field: 'body', code: problem.toUpperCase(), message: 'Kiểm tra nội dung gửi lên' }],
  });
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
 * consumes every body sent on the path: the create body is parsed strictly, any other body is
 * drained unread. A malformed, non-JSON, compressed or oversized body gets the canonical envelope.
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
      const create = req.method === 'POST' && /^\/?(?:[?#]|$)/.test(req.url ?? '');
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (create && (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type'])))
        return reject(req, res, 'not_json');
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const fail = (problem: Problem) => {
        if (done) return;
        done = true;
        chunks.length = 0;
        reject(req, res, problem);
      };
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > RATE_VERSION_BODY_LIMIT) return fail('too_large');
        if (create) chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        if (create) {
          try {
            req.body = parseRateVersionBody(Buffer.concat(chunks));
          } catch {
            return fail('invalid_json');
          }
        }
        done = true;
        next();
      });
      req.on('error', () => fail('invalid_json'));
    }
  );
}
