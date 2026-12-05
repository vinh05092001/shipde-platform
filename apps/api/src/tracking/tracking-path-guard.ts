/**
 * The tracking, label (FEAT-LBL-01) and FEAT-SHP-06 cancel routes, the expected-fee (FEAT-AUD-01)
 * and fee-discrepancy (FEAT-AUD-03) reads and the audit run (FEAT-AUD-08) routes as Express matches
 * them: optional absolute-form origin, case-insensitive, optional trailing slash. Groups: prefix,
 * the shipment id, run id or waybill segment, the rest of the target. Covers
 * `shipments/{id}/tracking`, `shipments/{id}/tracking/events` (A2), `shipments/{id}/label`,
 * `shipments/{id}/cancel`, `shipments/{id}/expected-fee`, `shipments/{id}/fee-discrepancies`,
 * `shipments/{id}/audit-runs`, `audit-runs/{id}` and `tracking/waybills/{waybill}` (A2). Each
 * replacement decodes cleanly and is neither a UUID nor a stored waybill form (`~` is never part of
 * one), so the service answers its audited 404.
 */
const TRACKING_TARGETS: Array<[RegExp, string]> = [
  [
    /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipments\/)([^/?#]+)(\/(?:tracking(?:\/events)?|label|cancel|expected-fee|fee-discrepancies|audit-runs)\/?(?:[?#].*)?)$/is,
    'invalid',
  ],
  [
    /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/audit-runs\/)([^/?#]+)(\/?(?:[?#].*)?)$/is,
    'invalid',
  ],
  [
    /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/tracking\/waybills\/)([^/?#]+)(\/?(?:[?#].*)?)$/is,
    '~invalid',
  ],
];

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
  for (const [target, unknown] of TRACKING_TARGETS) {
    const m = target.exec(url);
    if (m) return decodable(m[2]) ? url : `${m[1]}${unknown}${m[3]}`;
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
