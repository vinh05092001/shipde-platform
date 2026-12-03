import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { isJsonMediaType, jsonProblem } from '../shipment-drafts/shipment-draft-body-parser';

/** The custody routes as Express matches them; groups: prefix, return id, the rest of the target. */
const CUSTODY_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/returns\/)([^/?#]+)(\/custody(?:\/handovers)?\/?(?:[?#].*)?)$/is;
const READ_PATH = /^\/api\/v1\/returns\/[^/]+\/custody\/?$/i;
const HANDOVER_PATH = /^\/api\/v1\/returns\/[^/]+\/custody\/handovers\/?$/i;
/** `{"to_user_id":"<uuid>"}` fits many times over. */
export const HANDOVER_BODY_LIMIT = 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };
type Problem = 'TOO_LONG' | 'INVALID_JSON' | 'NOT_JSON' | 'NOT_ALLOWED' | 'DUPLICATE_KEY';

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

function reject(req: BodyRequest, res: ServerResponse, problem: Problem) {
  req.resume();
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const status = problem === 'TOO_LONG' ? 413 : 400;
  const message = 'Nội dung yêu cầu không hợp lệ';
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  // The submitted text is never echoed.
  res.end(
    JSON.stringify({
      error: {
        code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
        message,
        retryable: false,
        fields: [{ field: 'body', code: problem, message }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/** Reads a handover body strictly: identity-encoded UTF-8 JSON, no repeated keys, bounded. */
function readHandover(req: BodyRequest, res: ServerResponse, next: () => void) {
  const length = req.headers['content-length'];
  if (length !== undefined && /^\d+$/.test(length) && Number(length) > HANDOVER_BODY_LIMIT)
    return reject(req, res, 'TOO_LONG');
  const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
  if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
    return reject(req, res, 'NOT_JSON');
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
    if (size > HANDOVER_BODY_LIMIT) return fail('TOO_LONG');
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (done) return;
    let text: string;
    try {
      text = UTF8.decode(Buffer.concat(chunks));
      req.body = JSON.parse(text);
    } catch {
      return fail('INVALID_JSON');
    }
    if (jsonProblem(text) === 'duplicate_key') return fail('DUPLICATE_KEY');
    done = true;
    next();
  });
  req.on('error', () => fail('INVALID_JSON'));
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser (D6): rewrites an undecodable return
 * id, answers any body sent with the custody read with the canonical 400 (never read), and reads the
 * handover body itself, so the global parser never answers these routes with a non-canonical
 * 400/413/415. A request without a body continues; the service turns that into a field error.
 */
export function registerReturnCustodyHttp(app: { use: (...args: any[]) => unknown }): void {
  app.use(function returnCustodyHttp(req: BodyRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteCustodyPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!declaresBody(req.headers) || req.readableEnded) return next();
    if (req.method === 'GET' && READ_PATH.test(pathname)) return reject(req, res, 'NOT_ALLOWED');
    if (req.method === 'POST' && HANDOVER_PATH.test(pathname)) return readHandover(req, res, next);
    next();
  });
}
