import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The record route as Express matches it: optional absolute-form origin, case-insensitive, optional
 * trailing slash. Groups: prefix, statement id, `/billable-events` plus the rest of the target.
 */
const RECORD_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/billing\/carrier-statements\/)([^/?#]+)(\/billable-events\/?(?:[?#].*)?)$/is;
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

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`, ...), is a body. */
function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * FEAT-BIL-01 D8, registered in `applyBodyParsers` before the global JSON parser. An undecodable
 * statement id (`%FF`) would become Express's own 400 quoting the value; it is replaced by a fixed
 * unknown id, so the guards run (401/403 first) and the service answers the canonical 404. The
 * command takes no body: one is answered with the canonical 400, never read, so no parser 413/415.
 */
export function registerBillingRequestGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function billingRequestGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    const m = req.url ? RECORD_TARGET.exec(req.url) : null;
    if (!m) return next();
    if (!decodable(m[2])) req.url = `${m[1]}${UNKNOWN}${m[3]}`;
    if (!hasBody(req.headers)) return next();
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
          message: 'Lệnh ghi nhận phí sử dụng không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
