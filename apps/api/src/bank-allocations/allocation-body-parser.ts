import {
  type BankBodyRequest,
  parseBankStatementBody,
  readBankStatementBody,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';

/** The allocation routes as Express matches them: case-insensitive, optional trailing slash. */
const ALLOCATE_PATH = /^\/api\/v1\/bank-allocations\/?$/i;
/** A2 reversal (D15): any id segment, so a malformed id is answered by the controller, not here. */
const REVERSE_PATH = /^\/api\/v1\/bank-allocations\/[^/]+\/reverse\/?$/i;
/** Four short fields: anything larger is not an allocation (D9). */
export const ALLOCATION_BODY_LIMIT = 4 * 1024;
/** A JSON number written as a plain integer: no fraction, exponent or leading zero. */
const INTEGER_LITERAL = /^-?(?:0|[1-9][0-9]*)$/;

/**
 * JSON.parse rounds `1.5e0`, `100.0` and 17-digit literals to numbers that look valid. A number not
 * written as a plain integer becomes NaN, so the input check refuses it instead of reading a
 * rounded amount. The source text needs a runtime with JSON.parse source access (Node 21+); without
 * it every number is refused (fail closed).
 */
function exactNumbers(_key: string, value: unknown, context?: { source?: unknown }): unknown {
  if (typeof value !== 'number') return value;
  const source = context?.source;
  return typeof source === 'string' && INTEGER_LITERAL.test(source) ? value : Number.NaN;
}

/**
 * Strict reading: the bank statement reader's checks (JSON media type, valid UTF-8, JSON text, no
 * duplicated top-level key), then the value with every number checked against its literal.
 */
export function parseAllocationBody(contentType: string | undefined, raw: Buffer): unknown {
  parseBankStatementBody(contentType, raw);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  return JSON.parse(text, exactNumbers as (key: string, value: unknown) => unknown);
}

/**
 * Route reader for `POST /api/v1/bank-allocations` (FEAT-BNK-03 D3, D7) and its A2 reversal
 * `POST /api/v1/bank-allocations/{id}/reverse` (D15), registered in
 * `applyBodyParsers` before the global JSON parser. A session without its own shop gets 403 before
 * the body is read, so this reader only sets the request aside, unread, with the FEAT-IMP-05
 * helper; the controller reads it with `readAllocationBody` once the guards and the shop check
 * passed (malformed 400, oversized 413, canonical envelope).
 */
export function registerAllocationBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function bankAllocationJsonParser(req: BankBodyRequest, _res: unknown, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST') return next();
    if (!ALLOCATE_PATH.test(pathname) && !REVERSE_PATH.test(pathname)) return next();
    setBankBodyAside(req, ALLOCATION_BODY_LIMIT);
    next();
  });
}

/** Reads the set-aside body after authorization; rejects with FEAT-IMP-05's `BankBodyError`. */
export function readAllocationBody(req: BankBodyRequest): Promise<unknown> {
  return readBankStatementBody(req, parseAllocationBody);
}
