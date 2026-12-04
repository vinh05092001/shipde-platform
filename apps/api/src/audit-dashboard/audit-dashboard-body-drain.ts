import type { IncomingMessage, ServerResponse } from 'node:http';

/** The dashboard path as Express matches it: case-insensitive, optional trailing slash. */
const DASHBOARD_PATH = /^\/api\/v1\/audit-dashboard\/?$/i;

type DrainRequest = IncomingMessage & { path?: string };

/**
 * FEAT-DASH-03 D8: the dashboard is a GET without a body. Any body sent anyway is discarded unread
 * (streamed away, never buffered or parsed), so the global JSON parser, which skips a finished
 * request, can never answer a malformed, oversized or wrongly encoded body with a non-canonical
 * 400/413/415. Register it in `applyBodyParsers` before the global JSON parser.
 */
export function registerAuditDashboardBodyDrain(app: { use: (...args: any[]) => unknown }): void {
  app.use(function auditDashboardBodyDrain(
    req: DrainRequest,
    _res: ServerResponse,
    next: () => void
  ) {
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
