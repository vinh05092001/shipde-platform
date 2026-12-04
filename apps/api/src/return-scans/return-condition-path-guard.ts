/**
 * The condition route and, since FEAT-RET-02 A2, the receipt read route as Express matches them:
 * optional absolute-form origin, case-insensitive, optional trailing slash. Groups: prefix, receipt
 * id, an optional `/condition` plus the rest of the target.
 */
const CONDITION_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/returns\/scans\/)([^/?#]+)((?:\/condition)?\/?(?:[?#].*)?)$/is;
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
 * FEAT-RET-03 D8: Express decodes `:receiptId` before Nest runs, and an undecodable segment (`%FF`)
 * would become its own 400 outside the canonical envelope. Such a segment is replaced with a fixed
 * unknown value, so the guards answer 401/403 first and the service then answers the canonical 404.
 */
export function rewriteConditionPath(url: string): string {
  const m = CONDITION_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Registered with the other path guards, before any route-scoped reader and the routes. */
export function registerConditionPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function conditionPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteConditionPath(req.url);
    next();
  });
}
