import type { IncomingMessage } from 'node:http';

/**
 * The raw import record routes as Express matches them: optional absolute-form origin,
 * case-insensitive, optional `/content`, `/lineage` or `/supersede` (A3 D18), optional trailing
 * slash. Groups: prefix, id, rest.
 */
const RAW_IMPORT_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/raw-imports\/)([^/?#]+)((?:\/(?:content|lineage|supersede))?\/?(?:[?#].*)?)$/is;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

/** The body-free reads as Express routes them: list, record, content and lineage, optional trailing slash. */
const READ_PATH = /^\/api\/v1\/raw-imports(?:\/[^/]+(?:\/(?:content|lineage))?)?\/?$/i;

type BodyRequest = IncomingMessage & { path?: string; body?: unknown };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * FEAT-IMP-01 D13: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`)
 * would become Express's own 400 outside the canonical envelope. The segment is replaced with a
 * fixed unknown value, so the request still passes the session and permission guards (401/403
 * first) and then gets the canonical 404 RAW_IMPORT_NOT_FOUND. The raw value is never kept.
 */
export function rewriteRawImportPath(url: string): string {
  const m = RAW_IMPORT_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Registered in `applyBodyParsers` before the route-scoped readers and the routes. */
export function registerRawImportPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function rawImportPathGuard(req: BodyRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteRawImportPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !READ_PATH.test(pathname)) return next();
    // D13: the reads take no body. One sent anyway is drained unread and the global JSON parser
    // skips the finished request, so a malformed or oversized body never bypasses 401/403 first.
    req.body = {};
    if (req.readableEnded) return next();
    req.once('end', () => next());
    req.once('error', () => req.destroy());
    req.resume();
  });
}
