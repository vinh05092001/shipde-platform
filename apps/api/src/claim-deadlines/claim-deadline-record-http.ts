import type { IncomingMessage } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { hasBody } from './claim-deadline-body-guard';

/**
 * The record route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, claim id, `/deadline` plus the rest of the target.
 */
const RECORD_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/claims\/)([^/?#]+)(\/deadline\/?(?:[?#].*)?)$/is;
/** The pathname Express routes on. */
const RECORD_PATH = /^\/api\/v1\/claims\/[^/]+\/deadline\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type RecordRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  _body?: boolean;
  claimDeadlineBodyRefused?: boolean;
};

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D14: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its
 * own 400 outside the envelope. Such a segment becomes a fixed unknown id, so the guards answer
 * 401/403 first and the service then gives the canonical 404. The raw value is never kept.
 */
export function rewriteRecordPath(url: string): string {
  const m = RECORD_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** D14: a refused body is raised only after the session, permission and shop checks. */
export function raiseRecordBodyError(req: { claimDeadlineBodyRefused?: boolean }): void {
  if (!req.claimDeadlineBodyRefused) return;
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Lệnh ghi hạn khiếu nại không nhận nội dung',
    false,
    undefined,
    [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }]
  );
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser. Rewrites an undecodable claim
 * id; on `POST /api/v1/claims/{id}/deadline` a body is drained unread and recorded as refused, and
 * the request no longer declares one, so no later parser answers 400/413/415 before the guards.
 */
export function registerClaimDeadlineRecordHttp(app: { use: (...args: any[]) => unknown }): void {
  app.use(function claimDeadlineRecordReader(req: RecordRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteRecordPath(req.url);
    const pathname = (req.url ?? '').split('?')[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '');
    if (req.method !== 'POST' || !RECORD_PATH.test(pathname)) return next();
    if (hasBody(req.headers)) {
      req.claimDeadlineBodyRefused = true;
      req.resume();
    }
    req.body = undefined;
    req._body = true;
    delete req.headers['content-length'];
    delete req.headers['transfer-encoding'];
    next();
  });
}
