import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The audit dashboard routes as Express matches them: summary, findings list, and single-finding
 * detail (case-insensitive, optional trailing slash).
 */
const DASHBOARD_PATH = /^\/api\/v1\/audit-dashboard(?:\/findings(?:\/[^/]+)?)?\/?$/i;
const FINDING_DETAIL_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/audit-dashboard\/findings\/)([^/?#]+)(\/?(?:[?#].*)?)$/is;
/** Decodes cleanly and is not a UUID, so the service answers canonical 404 after guards. */
const UNKNOWN = 'invalid';

type DrainRequest = IncomingMessage & { path?: string };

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
 * own non-canonical 400. Replace it with a fixed unknown value so session/RBAC guards run first
 * and the service answers canonical 404 RESOURCE_NOT_FOUND.
 */
export function rewriteAuditDashboardPath(url: string): string {
  const m = FINDING_DETAIL_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * FEAT-DASH-03 D8/D14: the dashboard and its drill-down routes are GETs without a body. An
 * undecodable finding id is rewritten first; any body sent anyway is discarded unread (streamed
 * away, never buffered or parsed), so the global JSON parser can never answer a malformed,
 * oversized or wrongly encoded body with a non-canonical 400/413/415. Registered in
 * `applyBodyParsers` before the global JSON parser.
 */
export function registerAuditDashboardBodyDrain(app: { use: (...args: any[]) => unknown }): void {
  app.use(function auditDashboardBodyDrain(
    req: DrainRequest,
    _res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewriteAuditDashboardPath(req.url);
    // Match the pathname Express routes on, so an absolute-form target cannot skip the drain.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!DASHBOARD_PATH.test(pathname) || req.readableEnded) return next();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      next();
    };
    req.on('end', finish);
    req.on('error', finish);
    req.resume();
  });
}
