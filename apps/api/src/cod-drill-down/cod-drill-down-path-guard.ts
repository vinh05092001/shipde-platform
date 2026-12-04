import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The drill-down route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, shipment id, `/drill-down` plus the rest of the target.
 */
const DRILL_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/cod-ledger\/)([^/?#]+)(\/drill-down\/?(?:[?#].*)?)$/is;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D8, as FEAT-AVL-02 D7: Express decodes `:shipmentId` before Nest runs, and an undecodable segment
 * (`%FF`) would become Express's own 400 outside the canonical envelope. It is replaced by a fixed
 * unknown value, so the guards still answer 401/403 first and the service then gives the canonical
 * 404. The raw value is never kept.
 */
export function rewriteDrillDownPath(url: string): string {
  const m = DRILL_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

type DrainRequest = IncomingMessage & { url?: string };

/**
 * Registered in `applyBodyParsers` before the global JSON parser. Rewrites an undecodable id, then
 * discards any body sent on this GET unread (FEAT-COD-01 D8), so the global parser, which skips a
 * finished request, never answers a malformed or oversized body outside the canonical envelope.
 */
export function registerCodDrillDownGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function codDrillDownGuard(req: DrainRequest, _res: ServerResponse, next: () => void) {
    if (!req.url || !DRILL_TARGET.test(req.url)) return next();
    req.url = rewriteDrillDownPath(req.url);
    if (req.readableEnded) return next();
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
