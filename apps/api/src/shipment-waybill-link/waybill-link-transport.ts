/**
 * The link route as Express matches it: optional absolute-form origin, case-insensitive, optional
 * trailing slash. Groups: prefix, draft id, `/waybill-link` plus the rest of the target.
 */
const LINK_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipment-drafts\/)([^/?#]+)(\/waybill-link\/?(?:[?#].*)?)$/is;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';
const NUMBER = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

export type JsonProblem = 'duplicate_key' | 'non_integer_number';

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D7, as FEAT-AVL-02 D7: an undecodable draft id (`%FF`) would become Express's own 400 outside the
 * canonical envelope. It is replaced by a fixed unknown value, so the guards still answer 401/403
 * first and the service then gives the canonical 404. The raw value is never kept.
 */
export function rewriteWaybillLinkPath(url: string): string {
  const m = LINK_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** True for a request target naming the link route (path only; query and fragment ignored). */
export function isWaybillLinkTarget(url: string): boolean {
  return LINK_TARGET.test(url);
}

/** Registered in `applyBodyParsers` before any route-scoped reader and the routes. */
export function registerWaybillLinkPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function waybillLinkPathGuard(req: { url?: string }, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteWaybillLinkPath(req.url);
    next();
  });
}

/**
 * D7: checks text JSON.parse accepted for what it would hide. A repeated object key (the last one
 * silently wins, so the audited waybill could differ from the one a reviewer reads in the body) and
 * a number literal with a fraction or exponent that parses to an integer (`1.0000000000000001` is
 * 1, `1e0` is 1). A literal that stays fractional reaches field validation.
 */
export function jsonProblem(text: string): JsonProblem | null {
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const keys = stack[stack.length - 1];
      if (expectKey && keys) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (keys.has(key)) return 'duplicate_key';
        keys.add(key);
        expectKey = false;
      }
      i = j;
    } else if (c === '{' || c === '[') {
      stack.push(c === '{' ? new Set() : null);
      expectKey = c === '{';
    } else if (c === '}' || c === ']') stack.pop();
    else if (c === ',') expectKey = Boolean(stack[stack.length - 1]);
    else if (c === '-' || (c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i;
      const literal = NUMBER.exec(text)?.[0] ?? c;
      if (/[.eE]/.test(literal) && Number.isInteger(Number(literal))) return 'non_integer_number';
      i += literal.length - 1;
    }
  }
  return null;
}
