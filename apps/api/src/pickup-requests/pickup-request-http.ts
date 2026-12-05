import type { IncomingMessage, ServerResponse } from 'node:http';
import { hasDuplicateKey } from '../carrier-address-mapping/mapping-snapshot';
import { isJsonMediaType } from '../shipment-drafts/shipment-draft-body-parser';
import { sendError } from '../shipment-drafts/shipment-draft-http';

/** The collection route as Express matches it: case-insensitive, optional trailing slash. */
const COLLECTION = /^\/api\/v1\/pickup-requests\/?$/i;
/** The handover command of one request (FEAT-PUP-02 D7). */
const HANDOVER = /^\/api\/v1\/pickup-requests\/[^/]+\/handover\/?$/i;
/**
 * Any pickup request route: optional absolute-form origin, prefix, the id segment, an optional
 * handover or cancel (FEAT-PUP-01 A2) segment and the rest.
 */
const ITEM_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/pickup-requests\/)([^/?#]+)((?:\/(?:handover|cancel))?\/?(?:[?#].*)?)$/is;
const PREFIX = /^\/api\/v1\/pickup-requests(?:\/|$)/i;
/** 100 UUIDs and two short fields fit several times over. */
export const PICKUP_BODY_LIMIT = 16 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };
type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'not_allowed';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
  not_allowed: 'Yêu cầu này không nhận nội dung',
};

/** Content-Length is a decimal count (`00` is empty); anything else, or a transfer coding, is a body. */
function bodyLength(headers: IncomingMessage['headers']): number {
  if (headers['transfer-encoding'] !== undefined) return Infinity;
  const length = headers['content-length'];
  if (length === undefined) return 0;
  return /^\d+$/.test(length) ? Number(length) : Infinity;
}

function reject(req: BodyRequest, res: ServerResponse, problem: Problem) {
  req.resume();
  const message = MESSAGES[problem];
  // The submitted text is never echoed.
  sendError(req, res, problem === 'too_large' ? 413 : 400, {
    code: problem === 'too_large' ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message,
    retryable: false,
    fields: [{ field: 'body', code: problem.toUpperCase(), message }],
  });
}

/** Strict JSON: valid UTF-8, parseable, and no object repeats a key (JSON.parse keeps the last). */
export function parsePickupBody(raw: Buffer): unknown {
  const text = UTF8.decode(raw);
  const value: unknown = JSON.parse(text);
  if (hasDuplicateKey(text)) throw new Error('duplicate key');
  return value;
}

/**
 * D8: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its
 * own 400. The segment is replaced with a fixed non-UUID value, so the request passes the session
 * guards and then gets the canonical 404 from the service. The raw value is never kept.
 */
export function rewritePickupPath(url: string): string {
  const m = ITEM_TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}invalid${m[3]}`;
  }
}

/**
 * Route-scoped reader for /pickup-requests (D8), registered before the global JSON parser. Only the
 * create and the handover command (FEAT-PUP-02) read a body; a body on any other pickup route is
 * refused unread. A malformed, non-JSON, compressed, duplicate-key or oversized body gets the
 * canonical envelope with correlation id.
 */
export function registerPickupRequestBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function pickupRequestBodyParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewritePickupPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!PREFIX.test(pathname)) return next();
    const length = bodyLength(req.headers);
    if (length === 0) return next();
    const command = COLLECTION.test(pathname) || HANDOVER.test(pathname);
    if (req.method !== 'POST' || !command) return reject(req, res, 'not_allowed');
    if (length !== Infinity && length > PICKUP_BODY_LIMIT) return reject(req, res, 'too_large');
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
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
      if (size > PICKUP_BODY_LIMIT) return fail('too_large');
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        req.body = parsePickupBody(Buffer.concat(chunks));
      } catch {
        return fail('invalid_json');
      }
      done = true;
      next();
    });
    req.on('error', () => fail('invalid_json'));
  });
}
