import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The switch plan route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, shipment id, `/carrier-switch` plus the rest.
 */
const SWITCH_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipments\/)([^/?#]+)(\/carrier-switch\/?(?:[?#].*)?)$/is;
/** The pathname alone, as Express routes it. */
const SWITCH_PATH = /^\/api\/v1\/shipments\/[^/]+\/carrier-switch\/?$/i;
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
 * D7, as FEAT-TRK-04 D6: an undecodable id segment (`%FF`) would become Express's own 400 outside
 * the canonical envelope. It is replaced by a fixed unknown value, so the guards still answer
 * 401/403 first and the service then gives the canonical 404. The raw value is never kept.
 */
export function rewriteSwitchPath(url: string): string {
  const m = SWITCH_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * A request carries a body when it declares any transfer coding or a Content-Length that is not a
 * decimal zero (`0`, `00`, ...). A length that is not all digits is treated as a body too.
 */
export function hasBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * Registered in `applyBodyParsers` before every reader. Rewrites an undecodable id, then answers a
 * GET with a body with the canonical 400 (never read, so no parser 413/415 page); every other
 * request passes untouched.
 */
export function registerCarrierSwitchGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function carrierSwitchGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteSwitchPath(req.url);
    const pathname = (req.url ?? '').split(/[?#]/)[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '');
    if (req.method !== 'GET' || !SWITCH_PATH.test(pathname) || !hasBody(req.headers)) return next();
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
          message: 'Yêu cầu xem phương án đổi hãng không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
