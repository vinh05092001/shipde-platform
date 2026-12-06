import { expressTarget } from '../settlement-policies/settlement-policy-path-guard';

/**
 * The threshold approval and opening carry detail paths as Express matches them.
 * Groups: prefix, id, rest.
 */
const APPROVE_PATH =
  /^(\/api\/v1\/policies\/settlement-thresholds\/(?:opening-carry\/)?)([^/]+)(\/approve\/?)$/is;
const DETAIL_PATH = /^(\/api\/v1\/policies\/settlement-thresholds\/opening-carry\/)([^/]+)(\/?)$/is;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type UrlRequest = { url?: string };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * FEAT-SET-02 D13: Express decodes `:id` before Nest runs, so an undecodable segment (`%FF`) would
 * become Express's own 400 outside the canonical envelope. It is replaced with a fixed unknown
 * value: the request still meets the session and permission guards first (401/403) and then gets
 * the same 404 NOT_FOUND as an unknown id. Only the id segment of the routed pathname changes.
 */
export function rewriteSettlementThresholdPath(url: string): string {
  const { pathname, search } = expressTarget(url);
  const m = pathname === null ? null : (APPROVE_PATH.exec(pathname) ?? DETAIL_PATH.exec(pathname));
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}${search ?? ''}`;
}

/** Registered in `applyBodyParsers` before the route-scoped readers and the routes. */
export function registerSettlementThresholdPathGuard(app: {
  use: (...args: any[]) => unknown;
}): void {
  app.use(function settlementThresholdPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteSettlementThresholdPath(req.url);
    next();
  });
}
