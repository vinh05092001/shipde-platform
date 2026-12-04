import { parse, type ParsedUrlQuery } from 'node:querystring';

/**
 * Express 5's default 'simple' query parser is `querystring.parse(str)`, whose maxKeys default of
 * 1000 silently drops every pair after the 1000th. A request such as `?period=a&<999 fillers>&period=b`
 * then reaches a route with a single `period`, so per-route repeated-key and unknown-key checks
 * never see the extra keys (TASK-AI-274). This parser keeps the simple parser's semantics exactly
 * (`&` and `=` separators, `decodeURIComponent` decoding, repeated keys as arrays, a null-prototype
 * object) and only lifts the key cap.
 */
export function parseQueryWithoutKeyCap(query: string): ParsedUrlQuery {
  return parse(query, '&', '=', { maxKeys: 0 });
}

/** The part of an Express (or Nest Express) app this needs: the `set` setting writer. */
export interface QueryParserTarget {
  set(setting: string, value: unknown): unknown;
}

/** Installs {@link parseQueryWithoutKeyCap} as the app's 'query parser' (main.ts and HTTP specs). */
export function applyQueryParser(app: QueryParserTarget): void {
  app.set('query parser', parseQueryWithoutKeyCap);
}
