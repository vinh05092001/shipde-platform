/**
 * The recovery route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, draft id, `/recovery` plus the rest of the target.
 */
const RECOVERY_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipment-drafts\/)([^/?#]+)(\/recovery\/?(?:[?#].*)?)$/is;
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
 * D7, as FEAT-TRK-04 D6: Express decodes `:id` before Nest runs, and an undecodable segment
 * (`%FF`) would become Express's own 400 outside the canonical envelope. Such a segment is replaced
 * by a fixed unknown value, so the guards still answer 401/403 first and the service then gives
 * the canonical 404. The raw value is never kept.
 */
export function rewriteRecoveryPath(url: string): string {
  const m = RECOVERY_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Registered in `applyBodyParsers` before any route-scoped reader and the routes. */
export function registerRecoveryPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function recoveryPathGuard(req: { url?: string }, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteRecoveryPath(req.url);
    next();
  });
}
