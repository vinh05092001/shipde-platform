/**
 * The tracking and label routes (FEAT-LBL-01), the FEAT-SHP-06 cancel route, the expected-fee
 * (FEAT-AUD-01) and audit run (FEAT-AUD-08) routes as Express matches them: optional absolute-form
 * origin, case-insensitive, optional trailing slash. Groups: prefix, the shipment or run id, then the
 * rest of the target.
 */
const TARGETS = [
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipments\/)([^/?#]+)(\/(?:tracking|label|cancel|expected-fee|audit-runs)\/?(?:[?#].*)?)$/is,
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/audit-runs\/)([^/?#]+)(\/?(?:[?#].*)?)$/is,
];
/** Decodes cleanly and is not a UUID, so the service answers its audited 404. */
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
 * FEAT-TRK-04 D6: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would
 * become its own 400 that quotes the value, with no denial audit. This replaces such a segment with
 * a fixed unknown value, so the request passes the session guards (401/403 first) and then gets the
 * canonical audited 404 RESOURCE_NOT_FOUND from the service. The raw value is never kept.
 */
export function rewriteTrackingPath(url: string): string {
  for (const target of TARGETS) {
    const m = target.exec(url);
    if (m) return decodable(m[2]) ? url : `${m[1]}${UNKNOWN}${m[3]}`;
  }
  return url;
}

/** Registered first in `applyBodyParsers`, before any route-scoped reader and the routes. */
export function registerTrackingPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function trackingPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteTrackingPath(req.url);
    next();
  });
}
