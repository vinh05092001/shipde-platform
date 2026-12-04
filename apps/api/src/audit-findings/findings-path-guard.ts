import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The findings route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, shipment id, `/findings` plus the rest of the target.
 */
const FINDINGS_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipments\/)([^/?#]+)(\/findings\/?(?:[?#].*)?)$/is;
/** The pathname Express routes on. */
const FINDINGS_PATH = /^\/api\/v1\/shipments\/[^/]+\/findings\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type GuardRequest = IncomingMessage & { path?: string };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D6: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its
 * own non-canonical 400. Such a segment is replaced by a fixed unknown value, so the request still
 * passes the session guards (401/403 first) and then gets the canonical 404. The raw value is never
 * kept.
 */
export function rewriteFindingsPath(url: string): string {
  const m = FINDINGS_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * D6: the findings read is a GET without a body. The id is rewritten first; any body sent anyway is
 * then discarded unread (streamed away, never buffered or parsed), so the global JSON parser, which
 * skips a finished request, can never answer it with a non-canonical 400/413/415. Registered in
 * `applyBodyParsers` before the global JSON parser.
 */
export function registerFindingsPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function findingsPathGuard(req: GuardRequest, _res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteFindingsPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!FINDINGS_PATH.test(pathname) || req.readableEnded) return next();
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
