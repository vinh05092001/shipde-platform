import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The evidence route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, claim id, `/evidence` plus the rest of the target.
 */
const EVIDENCE_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/claims\/)([^/?#]+)(\/evidence\/?(?:[?#].*)?)$/is;
const EVIDENCE_PATH = /^\/api\/v1\/claims\/[^/]+\/evidence\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type GuardRequest = IncomingMessage & { path?: string };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D4: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its
 * own 400 quoting the value. Such a segment becomes a fixed unknown id, so the request still passes
 * the session guards (401/403 first) and then gets the canonical 404.
 */
export function rewriteEvidencePath(url: string): string {
  const m = EVIDENCE_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`, ...), is a body;
 * a length that is not all digits is refused as one too.
 */
export function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/** Registered first in `applyBodyParsers`, before any route-scoped reader and the routes. */
export function registerClaimEvidencePathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function claimEvidencePathGuard(req: GuardRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteEvidencePath(req.url);
    next();
  });
}

/**
 * D4: the read takes no body. Before the global JSON parser it answers any GET body with the
 * canonical 400 (never read, so no 413/415) and leaves every other request untouched.
 */
export function registerClaimEvidenceBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function claimEvidenceBodyGuard(
    req: GuardRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || !EVIDENCE_PATH.test(pathname) || !hasBody(req.headers))
      return next();
    req.resume();
    const raw = req.headers[CORRELATION_ID_HEADER];
    const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
    res.writeHead(400, {
      [CORRELATION_ID_HEADER]: correlationId,
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/json; charset=utf-8',
    });
    res.end(
      JSON.stringify({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Yêu cầu xem chứng cứ khiếu nại không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
