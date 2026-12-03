/**
 * The draft routes with an id as Express matches them: optional absolute-form origin,
 * case-insensitive, optional `/versions` or `/discard`, optional trailing slash. Groups: prefix, draft id, rest.
 */
const DRAFT_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipment-drafts\/)([^/?#]+)((?:\/versions|\/discard)?\/?(?:[?#].*)?)$/is;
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
 * FEAT-SHP-01 D11: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would
 * become Express's own 400 page outside the canonical envelope. This replaces such a segment with a
 * fixed unknown value, so the request still passes the session and permission guards (401/403 first)
 * and then gets the canonical 404 RESOURCE_NOT_FOUND. The raw value is never kept or echoed.
 */
export function rewriteShipmentDraftPath(url: string): string {
  const m = DRAFT_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Registered in `applyBodyParsers` before the route-scoped readers and the routes. */
export function registerShipmentDraftPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function shipmentDraftPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteShipmentDraftPath(req.url);
    next();
  });
}
