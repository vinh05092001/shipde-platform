import { parse } from 'node:url';

/**
 * Every settlement policy route with an id, matched against the pathname Express routes on:
 * case-insensitive, optional review verb, optional trailing slash. Groups: prefix, policy id, rest.
 */
const POLICY_PATH =
  /^(\/api\/v1\/policies\/settlement\/)([^/]+)((?:\/(?:submit|approve|reject))?\/?)$/is;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';
/** Characters that make `parseurl` leave its fast path for `url.parse`. */
const SLOW_PATH = /[\t\n\f\r # ﻿]/;

type UrlRequest = { url?: string };
type Target = { pathname: string | null; search: string | null };

/**
 * The pathname and search exactly as Express 5's router computes them (`parseurl(req)`): a target
 * that starts with `/` and has none of the fast-path stop characters is split at the first `?`;
 * anything else (absolute form, `#`, whitespace) goes through `url.parse`, which also turns `\`
 * into `/` in the path of a special scheme and escapes unsafe characters.
 */
export function expressTarget(url: string): Target {
  if (url.charCodeAt(0) === 0x2f && !SLOW_PATH.test(url)) {
    const q = url.indexOf('?');
    return q < 0
      ? { pathname: url, search: null }
      : { pathname: url.slice(0, q), search: url.slice(q) };
  }
  const parsed = parse(url);
  return { pathname: parsed.pathname, search: parsed.search };
}

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * FEAT-SET-01 D6/D12: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`)
 * would become Express's own 400 outside the canonical envelope. Such a segment is replaced with a
 * fixed unknown value, so the request still passes the session and permission guards (401/403
 * first) and then gets the same 404 NOT_FOUND as an unknown id. The raw value is never kept.
 *
 * Only the id segment of the routed pathname changes; the rest of the pathname and the search are
 * kept as Express parsed them. The result is in origin form: routing reads only the pathname, and
 * the host comes from the Host header either way.
 */
export function rewriteSettlementPolicyPath(url: string): string {
  const { pathname, search } = expressTarget(url);
  const m = pathname === null ? null : POLICY_PATH.exec(pathname);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}${search ?? ''}`;
}

/** Registered in `applyBodyParsers` before the route-scoped readers and the routes. */
export function registerSettlementPolicyPathGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function settlementPolicyPathGuard(req: UrlRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteSettlementPolicyPath(req.url);
    next();
  });
}
