import {
  type BankBodyRequest,
  readBankStatementBody,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';

/**
 * The unlink route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, link id, `/unlink` plus the rest of the target.
 */
const UNLINK_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/bank-reference-matches\/)([^/?#]+)(\/unlink\/?(?:[?#].*)?)$/is;
const UNLINK_PATH = /^\/api\/v1\/bank-reference-matches\/[^/]+\/unlink\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';
/** Two short fields: anything larger is not an unlink request (D16). */
export const UNLINK_BODY_LIMIT = 4 * 1024;

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D16, as A1 D10: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would
 * become Express's own 400 outside the canonical envelope. It is replaced by a fixed unknown value,
 * so the guards still answer 401/403 first and the controller then gives the canonical 404.
 */
export function rewriteUnlinkPath(url: string): string {
  const m = UNLINK_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * Route reader for `POST /api/v1/bank-reference-matches/{id}/unlink` (FEAT-BNK-01 D16), registered
 * in `applyBodyParsers` before the global JSON parser. A session without its own shop gets 403
 * before the body is read, so this reader only sets the request aside, unread, with the FEAT-IMP-05
 * helper; the controller reads it with `readUnlinkBody` once the guards and the shop check passed.
 */
export function registerUnlinkBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function bankReferenceUnlinkParser(
    req: BankBodyRequest & { path?: string },
    _res: unknown,
    next: () => void
  ) {
    if (req.url) req.url = rewriteUnlinkPath(req.url);
    const pathname = (req.url ?? '').split('?')[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '');
    if (req.method !== 'POST' || !UNLINK_PATH.test(pathname)) return next();
    setBankBodyAside(req, UNLINK_BODY_LIMIT);
    next();
  });
}

/** Reads the set-aside body after authorization; rejects with FEAT-IMP-05's `BankBodyError`. */
export function readUnlinkBody(req: BankBodyRequest): Promise<unknown> {
  return readBankStatementBody(req);
}
