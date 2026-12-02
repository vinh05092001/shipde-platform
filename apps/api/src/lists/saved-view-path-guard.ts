/**
 * The saved view routes as Express matches them: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, list key, `/views`, view id, rest of the target.
 */
const VIEW_PATH =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/lists\/)([^/?#]+)(\/views)(?:\/([^/?#]+))?(\/?(?:[?#].*)?)$/is;
/** Decodes cleanly, is not a registered list key and is not a UUID, so it ends in the 404. */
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
 * FEAT-COM-02 D15/D18: Express decodes `:listKey` and `:viewId` before Nest runs, and an undecodable
 * segment (`%FF`) would become its own 400 that quotes the value. This replaces such a segment with a
 * fixed unknown value, so the request passes the session guards (401/403 first) and then gets the
 * canonical 404 RESOURCE_NOT_FOUND from the saved view code. The raw value is never kept.
 */
export function rewriteSavedViewPath(url: string): string {
  const m = VIEW_PATH.exec(url);
  if (!m) return url;
  const [, prefix, listKey, views, viewId, rest] = m;
  if (decodable(listKey) && (viewId === undefined || decodable(viewId))) return url;
  const key = decodable(listKey) ? listKey : UNKNOWN;
  const id = viewId === undefined ? '' : `/${decodable(viewId) ? viewId : UNKNOWN}`;
  return `${prefix}${key}${views}${id}${rest}`;
}

/** Registered before the routes (see body-parsers.ts), like the route-scoped body readers. */
export function registerSavedViewPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function savedViewPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteSavedViewPath(req.url);
    next();
  });
}
