import {
  type BankBodyRequest,
  readBankStatementBody,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';

/**
 * The decision route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, import id, `/match-suggestions/decisions` plus the rest.
 */
const DECISION_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/bank-statements\/imports\/)([^/?#]+)(\/match-suggestions\/decisions\/?(?:[?#].*)?)$/is;
const DECISION_PATH =
  /^\/api\/v1\/bank-statements\/imports\/[^/]+\/match-suggestions\/decisions\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';
/** Five short fields: anything larger is not a decision (D11). */
export const DECISION_BODY_LIMIT = 4 * 1024;

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D11, as A1 D10: an undecodable import id (`%FF`) would become Express's own 400 outside the
 * canonical envelope. It is replaced by a fixed unknown value, so the guards still answer 401/403
 * first and the service then gives the canonical 404.
 */
export function rewriteDecisionPath(url: string): string {
  const m = DECISION_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * Route reader for `POST /api/v1/bank-statements/imports/{id}/match-suggestions/decisions`
 * (FEAT-BNK-02 D11), registered in `applyBodyParsers` before the global JSON parser: it only sets
 * the body aside, unread, with the FEAT-IMP-05 helper; the controller reads it with
 * `readDecisionBody` once the guards and the shop check passed.
 */
export function registerDecisionBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function bankMatchDecisionParser(
    req: BankBodyRequest & { path?: string },
    _res: unknown,
    next: () => void
  ) {
    if (req.url) req.url = rewriteDecisionPath(req.url);
    const pathname = (req.url ?? '').split('?')[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '');
    if (req.method !== 'POST' || !DECISION_PATH.test(pathname)) return next();
    setBankBodyAside(req, DECISION_BODY_LIMIT);
    next();
  });
}

/** Reads the set-aside body after authorization; rejects with FEAT-IMP-05's `BankBodyError`. */
export function readDecisionBody(req: BankBodyRequest): Promise<unknown> {
  return readBankStatementBody(req);
}
