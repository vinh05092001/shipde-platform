/**
 * Every settlement policy route with an id as Express matches it: optional absolute-form origin,
 * case-insensitive, optional review verb, optional trailing slash. Groups: prefix, policy id, rest.
 */
const POLICY_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/policies\/settlement\/)([^/?#]+)((?:\/(?:submit|approve|reject))?\/?(?:[?#].*)?)$/is;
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
 * FEAT-SET-01 D6/D12: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`)
 * would become Express's own 400 outside the canonical envelope. Such a segment is replaced with a
 * fixed unknown value, so the request still passes the session and permission guards (401/403
 * first) and then gets the same 404 NOT_FOUND as an unknown id. The raw value is never kept.
 */
export function rewriteSettlementPolicyPath(url: string): string {
  const m = POLICY_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Registered in `applyBodyParsers` before the route-scoped readers and the routes. */
export function registerSettlementPolicyPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function settlementPolicyPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteSettlementPolicyPath(req.url);
    next();
  });
}
