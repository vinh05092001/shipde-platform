import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { carriesBody } from '../carrier-statements/statement-reads-guard';

/**
 * The queue read, and the FEAT-MAT-04 A2 statement status list, as Express matches them: optional
 * absolute-form origin, case-insensitive, optional trailing slash. Groups: prefix, import id,
 * `/match-queue` or `/waybill-processing-statuses` plus the rest of the target.
 */
const QUEUE_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statements\/imports\/)([^/?#]+)(\/(?:match-queue|waybill-processing-statuses)\/?(?:[?#].*)?)$/is;
/** Decodes cleanly and is not a UUID, so the controller answers its canonical 404. */
const UNKNOWN = 'invalid';
/** The refusal the guard recorded for the controller to answer after the guards (D13). */
const BODY_REFUSED = Symbol('manualQueueBodyRefused');

type GuardRequest = IncomingMessage & { body?: unknown; [BODY_REFUSED]?: true };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** The queue target with an undecodable import id (`%FF`) replaced, or null for another route. */
export function queueRoute(url: string): string | null {
  const m = QUEUE_TARGET.exec(url);
  if (!m) return null;
  return decodable(m[2]) ? url : `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * Answers a recorded body refusal with the canonical 400 envelope and returns true. The controller
 * calls it after the guards, the shop check and the path id (D13); the body is never read.
 */
export function answerQueueBody(
  req: object,
  res: ServerResponse,
  message = 'Yêu cầu xem hàng đợi khớp thủ công không nhận nội dung'
): boolean {
  const guarded = req as GuardRequest;
  if (!guarded[BODY_REFUSED]) return false;
  const header = guarded.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  res.writeHead(400, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(
    JSON.stringify({
      error: {
        code: 'VALIDATION_ERROR',
        message,
        retryable: false,
        fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
      },
      meta: { correlation_id: correlationId },
    })
  );
  return true;
}

/**
 * FEAT-MAT-03 D13, registered in `applyBodyParsers` before the global JSON parser: an undecodable
 * import id is rewritten so the request reaches the guards (401/403 first) and the canonical 404,
 * and a GET or HEAD carrying a body is drained unread with its body headers dropped, so the global
 * parser never reads or judges it; the controller answers the recorded 400 after the guards.
 */
export function registerManualQueueGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function manualQueueGuard(req: GuardRequest, _res: ServerResponse, next: () => void) {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.url) return next();
    const target = queueRoute(req.url);
    if (target === null) return next();
    req.url = target;
    if (carriesBody(req.headers)) {
      req.resume();
      req[BODY_REFUSED] = true;
      req.body = undefined;
      delete req.headers['content-length'];
      delete req.headers['transfer-encoding'];
    }
    next();
  });
}
