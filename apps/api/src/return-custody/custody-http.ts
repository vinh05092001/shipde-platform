import type { IncomingMessage } from 'node:http';
import { isJsonMediaType, jsonProblem } from '../shipment-drafts/shipment-draft-body-parser';
import type { BodyProblem } from './custody-input';

/** The custody routes as Express matches them; groups: prefix, return id, the rest of the target. */
const CUSTODY_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/returns\/)([^/?#]+)(\/custody(?:\/handovers)?\/?(?:[?#].*)?)$/is;
const READ_PATH = /^\/api\/v1\/returns\/[^/]+\/custody\/?$/i;
const HANDOVER_PATH = /^\/api\/v1\/returns\/[^/]+\/custody\/handovers\/?$/i;
/** `{"to_user_id":"<uuid>"}` fits many times over. */
export const HANDOVER_BODY_LIMIT = 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

export type CustodyBodyRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  /** Set when the body is unusable; the service raises it after authorization (D6). */
  custodyBodyProblem?: BodyProblem;
};

/**
 * D6: Express decodes `:return_id` before Nest runs, and an undecodable segment (`%FF`) would become
 * its own 400 quoting the value. Such a segment becomes a fixed non-UUID, so the guards run first and
 * the service answers the canonical 404.
 */
export function rewriteCustodyPath(url: string): string {
  const m = CUSTODY_TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}invalid${m[3]}`;
  }
}

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`), is a body. */
export function declaresBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * Makes the request bodiless for every later parser: body-parser 2 ignores `_body` and reads any
 * request that declares a length or transfer coding, so the headers go (FEAT-MAT-04/LBL-02 pattern).
 */
function dropBodyHeaders(req: CustodyBodyRequest) {
  delete req.headers['content-length'];
  delete req.headers['transfer-encoding'];
}

/**
 * D6: authorization decides before any input is judged, so a body problem is never answered here.
 * It is recorded on the request, the body headers are dropped so the global JSON parser cannot
 * answer 400/413/415 either, the rest of the body is drained unread, and routing continues to the
 * guards; the service raises it as the canonical 400/413 once the caller is authorized.
 */
function defer(req: CustodyBodyRequest, next: () => void, problem: BodyProblem) {
  req.custodyBodyProblem = problem;
  req.body = undefined;
  dropBodyHeaders(req);
  req.resume();
  next();
}

/** Reads a handover body strictly: identity-encoded UTF-8 JSON, no repeated keys, bounded. */
function readHandover(req: CustodyBodyRequest, next: () => void) {
  const length = req.headers['content-length'];
  if (length !== undefined && /^\d+$/.test(length) && Number(length) > HANDOVER_BODY_LIMIT)
    return defer(req, next, 'TOO_LONG');
  const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
  if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
    return defer(req, next, 'NOT_JSON');
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  const fail = (problem: BodyProblem) => {
    if (done) return;
    done = true;
    chunks.length = 0;
    defer(req, next, problem);
  };
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size > HANDOVER_BODY_LIMIT) return fail('TOO_LONG');
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (done) return;
    let text: string;
    let body: unknown;
    try {
      text = UTF8.decode(Buffer.concat(chunks));
      body = JSON.parse(text);
    } catch {
      return fail('INVALID_JSON');
    }
    if (jsonProblem(text) === 'duplicate_key') return fail('DUPLICATE_KEY');
    done = true;
    req.body = body;
    dropBodyHeaders(req);
    next();
  });
  req.on('error', () => fail('INVALID_JSON'));
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser (D6): rewrites an undecodable return
 * id, records (never reads) any body sent with the custody read as NOT_ALLOWED, and reads the
 * handover body itself, dropping the body headers so the global parser never answers these routes
 * with a non-canonical 400/413/415. No problem is answered here: session and permission decide first and
 * the service raises it afterwards. A request without a body continues; the service turns that into
 * a field error.
 */
export function registerReturnCustodyHttp(app: { use: (...args: any[]) => unknown }): void {
  app.use(function returnCustodyHttp(req: CustodyBodyRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteCustodyPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!declaresBody(req.headers) || req.readableEnded) return next();
    const read = req.method === 'GET' && READ_PATH.test(pathname);
    if (!read && !(req.method === 'POST' && HANDOVER_PATH.test(pathname))) return next();
    if (read) return defer(req, next, 'NOT_ALLOWED');
    readHandover(req, next);
  });
}
