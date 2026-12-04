import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The reconciliation route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, shop id, `/tracking-reconciliation` plus the rest.
 */
const TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/admin\/shops\/)([^/?#]+)(\/tracking-reconciliation\/?(?:[?#].*)?)$/is;
const PATH = /^\/api\/v1\/admin\/shops\/[^/]+\/tracking-reconciliation\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404 after the guards. */
const UNKNOWN = 'invalid';

type BodyRequest = IncomingMessage & { body?: unknown };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** D14: an undecodable shop id (`%FF`) becomes a fixed unknown id instead of Express's own 400. */
export function rewriteReconcilePath(url: string): string {
  const m = TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Whether a request target is the reconciliation route, whatever its method. */
export function isReconcileTarget(url: string): boolean {
  const pathname = url.replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
  return PATH.test(pathname);
}

/**
 * D14: the reconciliation command reads no body. Registered before the global JSON parser: the
 * shop id is made decodable, and a body sent with the request is drained unread before routing
 * continues, so a malformed or oversized body can never bypass the canonical envelope.
 */
export function registerTrackingReconcileGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function trackingReconcileGuard(
    req: BodyRequest,
    _res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewriteReconcilePath(req.url);
    if (!isReconcileTarget(req.url ?? '')) return next();
    req.body = {};
    if (req.readableEnded) return next();
    req.once('end', () => next());
    // A broken upload has no request left to answer.
    req.once('error', () => req.destroy());
    req.resume();
  });
}
